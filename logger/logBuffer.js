"use strict";

/**
 * Shared, in-process ring buffer of everything written to stdout/stderr.
 * Used by the dashboard's Live Logs page (SSE) to show real console output
 * without needing a log file on disk. Lives in its own module (not on
 * global.GoatBot) so it can be patched in as early as possible, before
 * global.GoatBot even exists, and required safely from anywhere.
 */

const EventEmitter = require("events");

const MAX_LINES = 2000;
const buffer = [];
const emitter = new EventEmitter();
emitter.setMaxListeners(100);

let patched = false;

function pushLine(stream, text) {
    if (!text) return;
    const entry = { t: Date.now(), stream, text };
    buffer.push(entry);
    if (buffer.length > MAX_LINES) buffer.shift();
    emitter.emit("line", entry);
}

function patch() {
    if (patched) return;
    patched = true;

    const origStdoutWrite = process.stdout.write.bind(process.stdout);
    const origStderrWrite = process.stderr.write.bind(process.stderr);

    process.stdout.write = function (chunk, encoding, cb) {
        try { pushLine("stdout", chunk.toString()); } catch (_) { }
        return origStdoutWrite(chunk, encoding, cb);
    };

    process.stderr.write = function (chunk, encoding, cb) {
        try { pushLine("stderr", chunk.toString()); } catch (_) { }
        return origStderrWrite(chunk, encoding, cb);
    };
}

module.exports = { patch, buffer, emitter, MAX_LINES };
