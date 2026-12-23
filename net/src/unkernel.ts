// SPDX-License-Identifier: 0BSD
// The shape of unkernel's network backend, as its NetStack calls it. These
// are structural types: the test `types.check.ts` compares them with the
// declarations of the unkernel package.

export interface NetConnectionEvents {
	onConnect(): void;
	onData(data: Uint8Array): void;
	onEnd(): void;
	onDrain(): void;
	onClose(error: Error | null): void;
}

export interface NetConnection {
	write(data: Uint8Array): void;
	end(): void;
	destroy(): void;
	pause(): void;
	resume(): void;
	readonly buffered: number;
}

export interface NetDatagramEvents {
	onMessage(data: Uint8Array): void;
	onClose(error: Error | null): void;
}

export interface NetDatagramSocket {
	send(data: Uint8Array): void;
	close(): void;
}

export interface Address {
	host: string;
	port: number;
}

export interface NetBackend {
	connect(addr: Address, ev: NetConnectionEvents): NetConnection;
	udp?(addr: Address, ev: NetDatagramEvents): NetDatagramSocket;
	lookup(name: string): Promise<string[]>;
	ping?(host: string, timeoutMs: number): Promise<boolean>;
	close?(): void;
}
