// SPDX-License-Identifier: 0BSD
// Run delegated instructions with the SDK interpreter in a separate test module.
const std = @import("std");
const Machine = @import("src/a64/machine.zig").Machine;
const decode = @import("src/a64/decode.zig");

var storage: [16 * 1024 * 1024]u8 align(4096) = undefined;
var allocator: std.heap.FixedBufferAllocator = undefined;
var machine: Machine = undefined;

export fn reset() void {
	allocator = .init(&storage);
	machine = Machine.init(allocator.allocator()) catch @trap();
	machine.mapData(0x700000, 2);
}

export fn registers() usize {
	return @intFromPtr(&machine.regs);
}

export fn page(index: u32) usize {
	if (index >= 2) @trap();
	return @intFromPtr(machine.at(0x700000 + index * 4096).ptr);
}

export fn execute(raw: u32, pc: u64) u32 {
	const saved = machine.regs.pc;
	machine.regs.pc = pc;
	defer machine.regs.pc = saved;
	const result = decode.exec(.{
		.r = &machine.regs,
		.h = &machine.cpu.priv.hart,
		.m = machine.cpu,
	}, raw) catch return 1;
	return if (result == .next) 0 else 1;
}
