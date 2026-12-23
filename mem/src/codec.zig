// SPDX-License-Identifier: 0BSD
//! The codec of the snapshot file and of the chunk store: LZ4 blocks, XXH64
//! and a test for zero pages. It is one freestanding wasm module with fixed
//! buffers, so that it never grows its memory.
//!
//! Layout of the frame buffer (src/snapfile.ts writes it to disk as it is):
//!   0    head (32 bytes)
//!   32   run table (64 entries of 8 bytes)
//!   544  payload
const std = @import("std");

/// The largest input of one LZ4 block, and the size of a chunk to hash.
const RAW: u32 = 256 * 1024;
const PAGE: u32 = 4096;
const HEAD: u32 = 544;
const BOUND: u32 = RAW + RAW / 255 + 16;

var raw_buf: [RAW]u8 align(16) = undefined;
var frame_buf: [HEAD + BOUND]u8 align(16) = undefined;
/// For the hash of anything else, so that it never touches the pages in raw.
const MISC: u32 = 64 * 1024;
var misc_buf: [MISC]u8 align(16) = undefined;

const HASH_LOG = 14;
var table: [1 << HASH_LOG]u32 = undefined;

export fn raw_ptr() [*]u8 {
    return &raw_buf;
}
export fn frame_ptr() [*]u8 {
    return &frame_buf;
}

export fn misc_ptr() [*]u8 {
    return &misc_buf;
}

/// XXH64 of `len` bytes of the misc buffer.
export fn hash_misc(len: u32, seed: u64) u64 {
    return std.hash.XxHash64.hash(seed, misc_buf[0..@min(len, MISC)]);
}

/// XXH64 of `len` bytes of the raw buffer.
export fn hash_raw(len: u32, seed: u64) u64 {
    return std.hash.XxHash64.hash(seed, raw_buf[0..@min(len, RAW)]);
}

/// XXH64 of page `n` of the raw buffer, and never 0.
export fn hash_page(n: u32) u64 {
    if (n >= RAW / PAGE) return 0;
    return @max(1, std.hash.XxHash64.hash(0, raw_buf[n * PAGE ..][0..PAGE]));
}

/// XXH64 of the frame buffer from byte `from` to byte `to`.
export fn hash_frame(from: u32, to: u32, seed: u64) u64 {
    const end = @min(to, HEAD + BOUND);
    return std.hash.XxHash64.hash(seed, frame_buf[@min(from, end)..end]);
}

/// 1 if page `n` of the raw buffer holds only zero bytes.
export fn zero_page(n: u32) u32 {
    if (n >= RAW / PAGE) return 0;
    const words = std.mem.bytesAsSlice(u64, @as([]align(16) u8, @alignCast(raw_buf[n * PAGE ..][0..PAGE])));
    var i: usize = 0;
    while (i < words.len) : (i += 8) {
        const v: @Vector(8, u64) = words[i..][0..8].*;
        if (@reduce(.Or, v) != 0) return 0;
    }
    return 1;
}

inline fn read32(p: u32) u32 {
    return std.mem.readInt(u32, raw_buf[p..][0..4], .little);
}

const Out = struct {
    at: u32 = HEAD,

    fn byte(o: *Out, b: u8) void {
        frame_buf[o.at] = b;
        o.at += 1;
    }
    /// The rest of a length whose first 4 bits are in the token.
    fn length(o: *Out, n: u32) void {
        var left = n;
        while (left >= 255) : (left -= 255) o.byte(255);
        o.byte(@intCast(left));
    }
    fn sequence(o: *Out, lit: u32, lit_len: u32, offset: u32, match: u32) void {
        const ml: u32 = if (match == 0) 0 else match - 4;
        o.byte(@intCast((@as(u32, @min(lit_len, 15)) << 4) | @as(u32, @min(ml, 15))));
        if (lit_len >= 15) o.length(lit_len - 15);
        @memcpy(frame_buf[o.at..][0..lit_len], raw_buf[lit..][0..lit_len]);
        o.at += lit_len;
        if (match == 0) return;
        o.byte(@intCast(offset & 255));
        o.byte(@intCast(offset >> 8));
        if (ml >= 15) o.length(ml - 15);
    }
};

/// Compress `len` bytes of the raw buffer into the payload of the frame
/// buffer as one LZ4 block. Returns the size of the block.
export fn compress(len_in: u32) u32 {
    const len = @min(len_in, RAW);
    var o: Out = .{};
    var anchor: u32 = 0;
    // The format wants the last match to start 12 bytes before the end, and
    // the last 5 bytes to be literals.
    if (len >= 13) {
        const last_start = len - 12;
        const match_end = len - 5;
        @memset(&table, 0);
        var p: u32 = 1;
        var misses: u32 = 0;
        while (p <= last_start) {
            const v = read32(p);
            const h = (v *% 2654435761) >> (32 - HASH_LOG);
            var m = table[h];
            table[h] = p;
            if (p - m > 65535 or m >= p or read32(m) != v) {
                misses += 1;
                p += 1 + (misses >> 6);
                continue;
            }
            misses = 0;
            var s = p;
            while (s > anchor and m > 0 and raw_buf[s - 1] == raw_buf[m - 1]) {
                s -= 1;
                m -= 1;
            }
            var e = p + 4;
            var k = m + (p - s) + 4;
            while (e + 8 <= match_end) {
                const x = std.mem.readInt(u64, raw_buf[e..][0..8], .little) ^ std.mem.readInt(u64, raw_buf[k..][0..8], .little);
                if (x != 0) {
                    e += @ctz(x) >> 3;
                    break;
                }
                e += 8;
                k += 8;
            } else while (e < match_end and raw_buf[e] == raw_buf[k]) {
                e += 1;
                k += 1;
            }
            o.sequence(anchor, s - anchor, s - m, e - s);
            p = e;
            anchor = e;
            if (p <= last_start) table[(read32(p - 2) *% 2654435761) >> (32 - HASH_LOG)] = p - 2;
        }
    }
    o.sequence(anchor, len - anchor, 0, 0);
    return o.at - HEAD;
}

/// Decompress `clen` bytes of payload into the raw buffer. Returns the size,
/// or -1 for a block that is not correct. It never writes past the buffer.
export fn decompress(clen: u32) i32 {
    if (clen > BOUND) return -1;
    const end = HEAD + clen;
    var i: u32 = HEAD;
    var d: u32 = 0;
    while (i < end) {
        const token = frame_buf[i];
        i += 1;
        var lit: u32 = token >> 4;
        // Short sequences have no extra length bytes. Fixed copies avoid a
        // separate bounds check for each literal and match.
        if (lit < 15 and (token & 15) < 15 and end - i >= 16 and RAW - d >= 14 + 24) {
            const off = std.mem.readInt(u16, frame_buf[i + lit ..][0..2], .little);
            const dst = d + lit;
            if (off >= 8 and off <= dst) {
                raw_buf[d..][0..16].* = frame_buf[i..][0..16].*;
                const src = dst - off;
                // An eight-byte step also works when the match overlaps.
                inline for (0..3) |k| {
                    raw_buf[dst + k * 8 ..][0..8].* = raw_buf[src + k * 8 ..][0..8].*;
                }
                d = dst + (token & 15) + 4;
                i += lit + 2;
                continue;
            }
        }
        if (lit == 15) {
            while (true) {
                if (i >= end) return -1;
                const b = frame_buf[i];
                i += 1;
                lit += b;
                if (lit > RAW) return -1;
                if (b != 255) break;
            }
        }
        if (lit > end - i or lit > RAW - d) return -1;
        if (lit < 16 and end - i >= 16 and RAW - d >= 16) {
            raw_buf[d..][0..16].* = frame_buf[i..][0..16].*;
        } else @memcpy(raw_buf[d..][0..lit], frame_buf[i..][0..lit]);
        i += lit;
        d += lit;
        if (i == end) return @intCast(d);
        if (end - i < 2) return -1;
        const offset: u32 = @as(u32, frame_buf[i]) | (@as(u32, frame_buf[i + 1]) << 8);
        i += 2;
        if (offset == 0 or offset > d) return -1;
        var ml: u32 = (token & 15);
        if (ml == 15) {
            while (true) {
                if (i >= end) return -1;
                const b = frame_buf[i];
                i += 1;
                ml += b;
                if (ml > RAW) return -1;
                if (b != 255) break;
            }
        }
        ml += 4;
        if (ml > RAW - d) return -1;
        if (offset >= 16 and ml <= 16 and d <= RAW - 16) {
            // The next sequence overwrites any bytes after the match.
            raw_buf[d..][0..16].* = raw_buf[d - offset ..][0..16].*;
        } else if (offset == 1) {
            @memset(raw_buf[d..][0..ml], raw_buf[d - 1]);
        } else {
            // A repeated match can use the bytes just copied. Each copy is disjoint.
            var copied: u32 = 0;
            var available = offset;
            while (copied < ml) {
                const n = @min(available, ml - copied);
                @memcpy(raw_buf[d + copied ..][0..n], raw_buf[d - offset ..][0..n]);
                copied += n;
                available += n;
            }
        }
        d += ml;
    }
    return -1;
}
