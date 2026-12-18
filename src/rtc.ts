// The battery clock is independent of HALTCNT sleep. An explicit UTC seed
// makes a replay independent of host time, locality and daylight saving.
export const ticksPerSecond = 67_027_964;
const bcd = (n: number) => Math.floor(n / 10) * 16 + n % 10;
const binary = (n: number) => (n >>> 4) * 10 + (n & 15);

export class Rtc {
    private readonly date: Date;
    private readonly registers = new Uint8Array(8);
    private readonly alarms = [new Uint8Array(3), new Uint8Array(3)];
    private readonly buffer = new Uint8Array(7);
    private pins = 0;
    private command = -1;
    private shift = 0;
    private bits = 0;
    private byte = 0;
    private phase = 0;
    private origin = 0;
    private weekday = 0;
    deadline = Math.ceil(ticksPerSecond / 16);

    constructor(private readonly interrupt: () => void, epoch = 946684800) {
        if (!Number.isInteger(epoch) || epoch < 946684800 || epoch >= 4102444800) {
            throw new RangeError("RTC seed must be a Unix second in 2000–2099");
        }
        this.date = new Date(epoch * 1000);
        this.weekday = this.date.getUTCDay();
        this.registers[0] = 2;
    }

    private hour() {
        const h = this.date.getUTCHours();
        return bcd(this.registers[0] & 2 ? h : h % 12) | (h >= 12 ? 64 : 0);
    }

    private matches(alarm: Uint8Array) {
        const values = [this.weekday, this.hour(), bcd(this.date.getUTCMinutes())];
        return alarm.every((v, i) => !(v & 128) || (v & 127) === values[i]);
    }

    advance(tick: number) {
        while (tick >= this.deadline) {
            const status = this.registers[4], mode = status & 15;
            this.phase++;
            let pending = 0;
            if (mode === 1 || mode === 5) {
                const frequencies = this.alarms[0][0];
                for (let i = 0; i < 5; i++) {
                    if ((frequencies & (1 << i)) && !(this.phase % (16 >> i))) pending |= 16;
                }
            }
            if (this.phase === 16) {
                this.phase = 0;
                this.date.setTime(this.date.getTime() + 1000);
                if (this.date.getUTCFullYear() === 2100) this.date.setUTCFullYear(2000);
                if (!this.date.getUTCSeconds()) {
                    if (!this.date.getUTCMinutes() && !this.date.getUTCHours()) this.weekday = (this.weekday + 1) % 7;
                    if ([2, 3, 6, 7].includes(mode) || (mode === 4 && this.matches(this.alarms[0]))) pending |= 16;
                    if ((status & 64) && this.matches(this.alarms[1])) pending |= 32;
                }
            }
            if (pending) {
                this.registers[0] |= pending;
                this.interrupt();
            }
            if (!this.phase) this.origin += ticksPerSecond;
            this.deadline = this.origin + Math.ceil((this.phase + 1) * ticksPerSecond / 16);
        }
    }

    private select(command: number) {
        // Commands may use either wire ordering. Parameter bytes are always LSB first.
        if ((command & 15) !== 6) {
            let reversed = 0;
            for (let i = 0; i < 8; i++) reversed = (reversed << 1) | ((command >>> i) & 1);
            command = reversed;
        }
        if ((command & 15) !== 6) throw new Error("Invalid RTC command 0x" + command.toString(16));
        this.command = command;
        const reg = (command >> 4) & 7;
        this.buffer.fill(0);
        this.buffer[0] = this.registers[reg];
        const d = this.date;
        if (reg === 2 || reg === 6) {
            if (reg === 2) this.buffer.set([bcd(d.getUTCFullYear() - 2000), bcd(d.getUTCMonth() + 1), bcd(d.getUTCDate()), this.weekday]);
            this.buffer.set([this.hour(), bcd(d.getUTCMinutes()), bcd(d.getUTCSeconds())], reg === 2 ? 4 : 0);
        } else if (reg === 1 || reg === 5) this.buffer.set(this.alarms[reg >> 2]);
        if (!reg && (command & 128)) this.registers[0] &= 15;
    }

    private write(value: number) {
        const reg = (this.command >> 4) & 7, i = this.byte++;
        if (reg === 1 || reg === 5) {
            if (i < 3) this.alarms[reg >> 2][i] = value;
        } else if (reg === 2 || reg === 6) {
            this.buffer[i] = value;
            if (i !== (reg === 2 ? 6 : 2)) return;
            const a = this.buffer, p = i - 2, d = this.date;
            if (reg === 2) {
                d.setUTCFullYear(2000 + binary(a[0]), binary(a[1] & 31) - 1, binary(a[2] & 63));
                this.weekday = a[3] % 7;
            }
            const hour = binary(a[p] & 63);
            d.setUTCHours(this.registers[0] & 2 ? hour : hour % 12 + (a[p] & 64 ? 12 : 0),
                binary(a[p + 1] & 127), binary(a[p + 2] & 127));
        } else if (i === 0) {
            if (!reg && (value & 1)) {
                this.registers.fill(0);
                this.alarms.forEach(a => a.fill(0));
                this.date.setTime(946684800000);
                this.weekday = 6;
            }
            this.registers[reg] = reg ? value : value & 14;
        }
    }

    access(value?: number) {
        if (value === undefined) return this.pins;
        const old = this.pins;
        this.pins = value & 0xff;
        if (!(value & 4) || !(old & 4)) {
            this.bits = this.byte = this.shift = 0;
            this.command = -1;
        } else if (!(old & 2) && (value & 2)) {
            if (value & 16) {
                this.shift |= (value & 1) << this.bits++;
                if (this.bits === 8) {
                    if (this.command < 0) this.select(this.shift);
                    else if (!(this.command & 128)) this.write(this.shift);
                    this.bits = this.shift = 0;
                }
            } else if (this.command >= 128) {
                this.pins = (this.pins & ~1) | ((this.buffer[this.byte] >>> this.bits++) & 1);
                if (this.bits === 8) { this.bits = 0; this.byte++; }
            }
        }
        return this.pins;
    }
}
