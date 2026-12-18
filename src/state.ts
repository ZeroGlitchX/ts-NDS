import { hash } from "fast-sha256";
import { Session } from "./session.js";
import { VideoWindow } from "./vram.js";
import type { Machine } from "./machine.js";

export function hexDigest(bytes: Uint8Array) {
    return Array.from(bytes, b => b.toString(16).padStart(2, "0")).join("");
}

export function digest(bytes: Uint8Array) { return hexDigest(hash(bytes)); }
export function identity(card: Uint8Array) { return digest(normalizeCard(card)); }

// Only trim uniform padding beyond a plausible declared end. Keep unknown
// trailing data, patches and the DSi section of an enhanced card distinct.
export function normalizeCard<T extends ArrayBufferLike>(card: Uint8Array<T>) {
    const view = new DataView(card.buffer, card.byteOffset, card.length);
    const word = (at: number) => view.getUint32(at, true);
    const end = word(0x80);
    if (!card[0x12] && end >= 512 && end < card.length &&
        end >= word(0x20) + word(0x2c) && end >= word(0x30) + word(0x3c) &&
        (card[end] === 0 || card[end] === 255)) {
        let i = end;
        while (i < card.length && card[i] === card[end]) i++;
        if (i === card.length) return card.subarray(0, end);
    }
    return card;
}

const version = 1;
const prefix = 16, checksum = 32;
const little = new Uint8Array(new Uint16Array([1]).buffer)[0];
const invalid = () => new Error("Damaged or incompatible DS state.");

// Both schema and state metadata contain only ASCII field names, hexadecimal
// identifiers and numeric data. Keep the codec independent of browser APIs.
function ascii(text: string, target = new Uint8Array(text.length)) {
    for (let i = 0; i < text.length; i++) target[i] = text.charCodeAt(i);
    return target;
}

// Walk the model built by this version, never object paths supplied by a file.
// Registers, caches and device buffers often have multiple views. Copy each
// backing store once and leave all of the fresh machine's aliases intact.
function layout(m: Machine) {
    const buffers: Uint8Array[] = [], fields: [object, string][] = [];
    const seen = new Set<object>();
    const { slot, video } = m.bus;
    const gx = video.gx, geometry = gx.geometry;
    function walk(obj: object) {
        if (seen.has(obj) || obj instanceof VideoWindow || obj === slot.content) return;
        seen.add(obj);
        if (ArrayBuffer.isView(obj)) return walk(obj.buffer);
        if (obj instanceof ArrayBuffer) {
            buffers.push(new Uint8Array(obj));
            return;
        }
        for (const key of Object.keys(obj).sort()) {
            const value = Reflect.get(obj, key);
            // Optional host callbacks can also be undefined on headless runs.
            if (typeof value === "function" || obj === m.bus && key === "trace" ||
                obj === m.bus.peripherals.spi && key === "microphone") continue;
            if (obj === geometry && ["strip", "shared", "polygons"].includes(key) ||
                obj === gx && key === "submitted" || obj === geometry.matrices && key === "combined" ||
                obj === m.bus.peripherals.spi && key === "pen" ||
                (obj === m.arm9 || obj === m.arm7) && key === "pendingBlock" || value instanceof Date) {
                // Variable length fields are explicitly handled below.
                continue;
            }
            if (value && typeof value === "object") walk(value);
            else fields.push([obj, key]);
        }
    }
    walk(m);
    // A field rename or buffer resize must fail closed, even when the
    // aggregate byte and field counts happen to stay the same.
    const schema = digest(ascii(JSON.stringify([
        fields.map(([, key]) => key), buffers.map(b => b.length)
    ])));
    return { buffers, fields, schema, bytes: buffers.reduce((n, b) => n + b.length, 0) };
}

function variable(m: Machine) {
    const { video, peripherals } = m.bus;
    const g = video.gx.geometry, strip = g["strip"];
    return {
        date: peripherals.rtc["date"].getTime(), pen: peripherals.spi.pen,
        nine: m.arm9["pendingBlock"], seven: m.arm7["pendingBlock"],
        combined: g.matrices["combined"] && Array.from(g.matrices["combined"]),
        strip, shared: Array.from(g["shared"], v => strip.includes(v) ? strip.indexOf(v) : v),
        polygons: g.polygons, submitted: video.gx.submitted
    };
}

function setVariable(m: Machine, data: ReturnType<typeof variable>) {
    const { video, peripherals } = m.bus;
    const g = video.gx.geometry;
    if (!Number.isSafeInteger(data.date) || data.strip.length > 4 || data.shared.length > 4 ||
        data.polygons.length > 2048 || data.submitted.length > 2048 ||
        (data.combined && data.combined.length !== 16)) throw invalid();
    peripherals.rtc["date"].setTime(data.date);
    peripherals.spi.pen = data.pen;
    m.arm9["pendingBlock"] = data.nine;
    m.arm7["pendingBlock"] = data.seven;
    g.matrices["combined"] = data.combined && Int32Array.from(data.combined);
    g["strip"].push(...data.strip);
    for (const v of data.shared) g["shared"].add(typeof v === "number" ? data.strip[v] : v);
    g.polygons = data.polygons;
    video.gx.submitted = data.submitted;
    video.vram.remap();
}

function scalar(value: unknown) {
    if (value === undefined) return null;
    if (value === Infinity) return "inf";
    if (typeof value === "boolean" || Number.isFinite(value)) return value;
    throw invalid();
}

export function snapshot(machine: Machine, id: string) {
    const { buffers, fields, schema, bytes } = layout(machine);
    const values = fields.map(([owner, key]) => scalar(Reflect.get(owner, key)));
    const json = JSON.stringify({ id, schema, values, dynamic: variable(machine) });
    const data = new Uint8Array(prefix + json.length + bytes + checksum);
    data.set([78, 68, 83, 83, version, little]); // NDSS
    const view = new DataView(data.buffer);
    view.setUint32(8, machine.bus.slot.backup.size, true);
    view.setUint32(12, json.length, true);
    ascii(json, data.subarray(prefix, prefix + json.length));
    let offset = prefix + json.length;
    for (const buffer of buffers) {
        data.set(buffer, offset);
        offset += buffer.length;
    }
    data.set(hash(data.subarray(0, offset)), offset);
    return data;
}

// All decoding and validation takes place on an isolated direct-boot session.
// Neither a bad record nor a different card may mutate the running machine.
export function restore(current: Session, id: string, data: Uint8Array) {
    if (!(data instanceof Uint8Array) || data.length < prefix + checksum || data.length > 32 * 1024 * 1024 ||
        data[4] !== version || data[5] !== little) throw invalid();
    const view = new DataView(data.buffer, data.byteOffset, data.byteLength);
    const slot = current.machine.bus.slot;
    if (view.getUint32(0) !== 0x4e445353 || view.getUint32(8, true) !== slot.backup.size ||
        hash(data.subarray(0, -checksum)).some((b, i) => b !== data[data.length - checksum + i])) throw invalid();
    let offset = prefix + view.getUint32(12, true);
    if (offset > data.length - checksum) throw invalid();
    let json = "";
    for (let i = prefix; i < offset; i += 8192) {
        json += String.fromCharCode(...data.subarray(i, Math.min(i + 8192, offset)));
    }
    const record = JSON.parse(json);
    if (record.id !== id) throw new Error("State belongs to a different card.");
    const next = new Session(slot.content, undefined, slot.backup.bytes);
    const m = next.machine;
    const { fields, buffers, bytes, schema } = layout(m);
    if (record.schema !== schema) throw invalid();
    if (offset + bytes + checksum !== data.length || fields.length !== record.values.length) throw invalid();
    fields.forEach(([owner, key], i) => {
        const raw = record.values[i];
        const value = raw === "inf" ? Infinity : raw === null ? undefined : raw;
        if (scalar(value) !== raw) throw invalid();
        Reflect.set(owner, key, value);
    });
    for (const buffer of buffers) {
        buffer.set(data.subarray(offset, offset + buffer.length));
        offset += buffer.length;
    }
    setVariable(m, record.dynamic);
    if (!Number.isSafeInteger(m.tick) || m.tick < 0 || m.bus.deadline < m.tick - m.bus.peripherals.slept) throw invalid();
    return next;
}
