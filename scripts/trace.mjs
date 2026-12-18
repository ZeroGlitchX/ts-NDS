import assert from "node:assert/strict";
import { hex } from "../dist/bus.js";
import { exchangeCard, resultAddress, runExchange } from "../tests/exchange.mjs";

console.log("DS direct entry · model ticks · FIFO depths after each transfer");
console.log("tick CPU  PC         opcode     access  address    value      9→7 7→9");
const { machine, timeout } = runExchange(exchangeCard(), e => {
    console.log(String(e.tick).padStart(4), "ARM" + e.cpu, hex(e.pc), hex(e.opcode),
        (e.kind + e.width).padEnd(7), hex(e.address), hex(e.value),
        String(e.from9).padStart(3), String(e.from7).padStart(3));
});
assert.equal(timeout, null);
const result = machine.bus.peekWord(9, resultAddress);
assert.equal(result, 42);
assert.equal(machine.bus.ipc.depth(9) + machine.bus.ipc.depth(7), 0);
console.log(`Completed at tick ${machine.tick} · RAM[${hex(resultAddress)}] = ${result} · both FIFOs empty`);

const disabled = runExchange(exchangeCard({ sender: false }));
assert.match(disabled.timeout, /ARM7 waiting for request/);
assert.equal(disabled.machine.tick, 100_000);
assert.equal(disabled.machine.bus.peekWord(9, resultAddress), 0);
console.log("Disabled sender (expected) —", disabled.timeout, "· result unchanged");
