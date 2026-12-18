import { frameMs } from "./session.js";
import { element, load, save } from "./dom.js";
import { StereoQueue, chime, maxBuffers } from "./audio.js";
import { microphoneAdc } from "./sound.js";

export function setupAudio(report: (message?: string) => void) {
    const volume = element<HTMLInputElement>("volume");
    const mute = element("mute");
    const test = element<HTMLButtonElement>("sound-test");
    const mic = element<HTMLButtonElement>("mic-toggle");
    const meter = element<HTMLMeterElement>("mic-level");
    let context: AudioContext | undefined, gain: GainNode | undefined, queue: StereoQueue | undefined;
    let running = false;
    let currentInput: Float32Array | undefined;
    let muted = load("mute") === "true";
    let timer = 0, playback = 0, request = 0, monitor = 0;
    let stream: MediaStream | undefined, input: MediaStreamAudioSourceNode | undefined;

    function update() {
        if (gain) gain.gain.value = muted ? 0 : volume.valueAsNumber / 100;
        const level = volume.value + "%";
        volume.style.setProperty("--level", level);
        element("volume-level").textContent = level;
        mute.setAttribute("aria-pressed", String(muted));
        mute.title = mute.ariaLabel = muted ? "Unmute" : "Mute";
    }

    volume.value = load("volume") || "50";
    volume.oninput = () => {
        muted = false;
        save("mute", "false");
        save("volume", volume.value);
        update();
    };
    mute.onclick = () => {
        muted = !muted;
        save("mute", String(muted));
        update();
    };
    update();

    function stopTest() {
        playback++;
        clearInterval(timer);
        queue?.pause();
        test.disabled = running;
        test.textContent = "Test";
    }

    function stopMic() {
        request++;
        cancelAnimationFrame(monitor);
        input?.disconnect();
        input = undefined;
        stream?.getTracks().forEach(track => track.stop());
        stream = undefined;
        mic.textContent = "Enable";
        mic.setAttribute("aria-pressed", "false");
        meter.value = 0;
        currentInput = undefined;
    }

    function stop() {
        stopTest();
        stopMic();
    }

    function open() {
        if (!context || context.state === "closed") {
            const audio = context = new AudioContext();
            gain = audio.createGain();
            gain.connect(audio.destination);
            queue = new StereoQueue(audio, gain);
            audio.onstatechange = () => {
                if (audio !== context) return;
                if (audio.state !== "running") stop();
                else if (running) queue?.resume();
            };
            update();
        }
        return context;
    }

    test.onclick = async () => {
        const token = ++playback;
        test.disabled = true;
        test.textContent = "…";
        try {
            const audio = open();
            await audio.resume();
            if (token !== playback) return;
            if (document.hidden || audio.state !== "running") return stopTest();
            if (muted) mute.click();
            const stereo = queue!;
            stereo.resume();
            const next = chime(stereo.sample);
            let more = true;
            function pump() {
                if (token !== playback) return;
                if (audio.state !== "running" || document.hidden) return stopTest();
                while (more && stereo.queued < maxBuffers) more = next();
                if (!more && !stereo.queued) stopTest();
            }
            timer = window.setInterval(pump, 10);
            pump();
        } catch {
            if (token !== playback) return;
            stopTest();
            report("Sound test unavailable. Check audio permissions for this page.");
        }
    };

    // No automatic requests, stored grants, speaker monitoring or recordings.
    mic.onclick = async () => {
        if (mic.getAttribute("aria-pressed") === "true") return stopMic();
        if (!navigator.mediaDevices?.getUserMedia) {
            report("Microphone unavailable. Use HTTPS or localhost and allow microphone access.");
            return;
        }
        const token = ++request;
        mic.setAttribute("aria-pressed", "true");
        mic.textContent = "Cancel";
        report();
        try {
            const audio = open();
            await audio.resume();
            if (token !== request) return;
            const result = await navigator.mediaDevices.getUserMedia({ audio: true });
            if (token !== request || document.hidden || audio.state !== "running") {
                result.getTracks().forEach(track => track.stop());
                if (token === request) stopMic();
                return;
            }
            stream = result;
            for (const track of result.getTracks()) {
                track.onended = () => { if (token === request) stopMic(); };
            }
            input = audio.createMediaStreamSource(result);
            const analyser = audio.createAnalyser();
            analyser.fftSize = 2048;
            input.connect(analyser);
            const data = new Float32Array(analyser.fftSize);
            mic.textContent = "Disable";
            const measure = () => {
                if (token !== request) return;
                analyser.getFloatTimeDomainData(data);
                // Keep one guest frame of the latest local mono samples.
                currentInput = data.subarray(-Math.round(audio.sampleRate * frameMs / 1000));
                let peak = 0;
                for (const s of data) peak = Math.max(peak, Math.abs(microphoneAdc(s) - 2048));
                meter.value = peak;
                monitor = requestAnimationFrame(measure);
            };
            measure();
        } catch {
            if (token !== request) return;
            stopMic();
            report("Microphone unavailable. Check the browser’s microphone permission and input device.");
        }
    };

    document.addEventListener("visibilitychange", () => { if (document.hidden) stop(); });
    window.addEventListener("pagehide", stop);
    navigator.mediaDevices?.addEventListener("devicechange", stop);

    function unlock() {
        try {
            const audio = open();
            if (audio.state !== "running") void audio.resume().catch(() => {});
        } catch {
            // The machine can still run without a Web Audio device.
        }
    }

    return {
        unlock,
        stopMic,
        play(active: boolean) {
            running = active;
            stopTest();
            if (running) {
                unlock();
                queue?.resume();
            }
        },
        get microphone() { return currentInput; },
        submit(audio: Int16Array) {
            if (!running || !queue || context?.state !== "running") return;
            queue.resume();
            queue.submit(audio);
        }
    };
}
