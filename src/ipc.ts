export type CpuId = 9 | 7;
export type Width = 8 | 16 | 32;

const sync = 0x04000180, control = 0x04000184;
const send = 0x04000188, receive = 0x04100000;
const enable = 0x8000, error = 0x4000;

// One outbound queue per CPU. The peer observes this same queue as its input.
class Port {
    sync = 0;
    control = 0;
    readonly words = new Uint32Array(16);
    head = 0;
    count = 0;
    last = 0;

    setControl(value: number) {
        if (value & 8) this.head = this.count = this.last = 0;
        // IRQ enables latch here. Delivery through IF/IE belongs to the interrupt controller.
        this.control = (value & 0x8404) | (this.control & error & ~value);
    }

    push(value: number) {
        if (!(this.control & enable)) return;
        if (this.count === 16) {
            this.control |= error;
            return;
        }
        this.words[(this.head + this.count) & 15] = value;
        this.count++;
    }

    popFrom(peer: Port) {
        if (!peer.count) {
            if (this.control & enable) this.control |= error;
            return peer.last;
        }
        const value = peer.words[peer.head];
        if (this.control & enable) {
            peer.last = value;
            peer.head = (peer.head + 1) & 15;
            peer.count--;
        }
        return value;
    }
}

export class Ipc {
    private readonly ports = { 9: new Port(), 7: new Port() };

    constructor(private readonly interrupt?: (cpu: CpuId, bit: number) => void) {}

    private signals(id: CpuId) {
        const own = this.ports[id], peer = this.ports[id === 9 ? 7 : 9];
        return (!own.count && (own.control & 4) ? 1 : 0) | (peer.count && (own.control & 0x400) ? 2 : 0);
    }

    private edges(id: CpuId, before: number) {
        const rising = this.signals(id) & ~before;
        if (rising & 1) this.interrupt?.(id, 17);
        if (rising & 2) this.interrupt?.(id, 18);
    }

    depth(sender: CpuId) { return this.ports[sender].count; }

    read(cpu: CpuId, address: number, width: Width) {
        const own = this.ports[cpu], peer = this.ports[cpu === 9 ? 7 : 9];
        if (address === sync && width === 16) return own.sync | ((peer.sync >>> 8) & 15);
        if (address === control && width === 16) {
            const tx = own.count === 0 ? 1 : own.count === 16 ? 2 : 0;
            const rx = peer.count === 0 ? 1 : peer.count === 16 ? 2 : 0;
            return own.control | tx | (rx << 8);
        }
        if (address === receive && width === 32) {
            const sender = cpu === 9 ? 7 : 9;
            const before = this.signals(sender);
            const value = own.popFrom(peer);
            this.edges(sender, before);
            return value;
        }
        throw new Error(`Unsupported IPC read${width} at 0x${address.toString(16)}`);
    }

    write(cpu: CpuId, address: number, width: Width, value: number) {
        const own = this.ports[cpu];
        const other = cpu === 9 ? 7 : 9;
        const self = this.signals(cpu), peer = this.signals(other);
        if (address === sync && width === 16) {
            own.sync = value & 0x4f00;
            if ((value & 0x2000) && (this.ports[other].sync & 0x4000)) this.interrupt?.(other, 16);
        } else if (address === control && width === 16) own.setControl(value);
        else if (address === send && width === 32) own.push(value);
        else throw new Error(`Unsupported IPC write${width} at 0x${address.toString(16)}`);
        this.edges(cpu, self);
        this.edges(other, peer);
    }
}
