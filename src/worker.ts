import { headerSize, inspectCard } from "./card.js";
import { saveSize } from "./backup.js";
import { digest, hexDigest, normalizeCard, restore, snapshot } from "./state.js";
import { Session, type FrameInput, type Frame } from "./session.js";

let session: Session, pending: Session | undefined, image: Uint8Array | undefined;
let id: string, revision = 0;

function output(frame: Frame, force = false) {
    const chip = session.machine.bus.slot.backup;
    const save = force || revision !== chip.revision ? chip.bytes.slice() : undefined;
    revision = chip.revision;
    return { tick: frame.tick, upper: frame.upper.slice(), lower: frame.lower.slice(),
        audio: frame.audio.slice(), save };
}

function start(next: Session) {
    const frame = next.frame({ held: 0, closed: false });
    session = next;
    image = undefined;
    revision = 0;
    return output(frame);
}

// The host serializes requests. A new card has its own isolated worker.
// For imports, test boot before committing storage or replacing the live core.
const actions = {
    async inspect(file: File) {
        const card = inspectCard(new Uint8Array(await file.slice(0, headerSize).arrayBuffer()), file.size);
        const bytes = new Uint8Array(await file.arrayBuffer());
        image = bytes;
        const normalized = normalizeCard(bytes);
        // Use native hashing where available. Local HTTP and older browsers
        // still share the same cartridge keys with Node and the offline file.
        id = self.crypto?.subtle ? hexDigest(new Uint8Array(await self.crypto.subtle.digest("SHA-256", normalized)))
            : digest(normalized);
        return { card, id, size: saveSize(image) };
    },
    boot(save: Uint8Array) {
        const source = image ?? session.machine.bus.slot.content;
        return start(new Session(source, Math.floor(Date.now() / 1000), save));
    },
    stage(save: Uint8Array) {
        const next = new Session(session.machine.bus.slot.content, Math.floor(Date.now() / 1000), save);
        next.frame({ held: 0, closed: false });
        pending = next;
    },
    commit(accept: boolean) {
        const next = pending;
        pending = undefined;
        if (!next || !accept) return;
        session = next;
        revision = 0;
        return screen(false);
    },
    frame(input: FrameInput) { return output(session.frame(input)); },
    snapshot() { return snapshot(session.machine, id); },
    restore(data: Uint8Array) {
        session = restore(session, id, data);
        return screen(true);
    }
};

function screen(force: boolean) {
    const { upper, lower } = session.machine.bus.video;
    return output({ tick: session.machine.tick, upper, lower, audio: new Int16Array(0) }, force);
}

export type Actions = typeof actions;
export type Output = ReturnType<Actions["frame"]>;

self.onmessage = async ({ data }) => {
    try {
        const action = actions[data.name as keyof Actions] as (arg: unknown) => unknown;
        const result = await action(data.arg);
        const transfer: ArrayBuffer[] = [];
        for (const value of result instanceof Uint8Array ? [result] : Object.values(result ?? {})) {
            if (ArrayBuffer.isView(value) && value.buffer instanceof ArrayBuffer) transfer.push(value.buffer);
        }
        self.postMessage({ result }, { transfer });
    } catch (error) {
        self.postMessage({ error: error instanceof Error ? error.message : "Card execution failed." });
    }
};
