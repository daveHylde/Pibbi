import { deriveSafetyNumber } from "./crypto.js";
import { HASH_LEN_SHA256, HASH_OFFSET_SHA256, NoiseXX_SHA256, } from "./noise-sha256.js";
// Noise_XX_25519_ChaChaPoly_SHA256 — SHA-256 HASHLEN=32
// symmetricState layout: [ck(32), h(32), cipher_state(40)] = 104 bytes
// h (handshake hash) lives at bytes [32..64].
const HASH_OFFSET = HASH_OFFSET_SHA256; // 32
const HASH_LEN = HASH_LEN_SHA256; // 32
const MSG_BUF_SIZE = 4096;
function _logStep(label, ss) {
    const h = Buffer.from(ss.subarray(32, 64)).toString("hex");
    const ck = Buffer.from(ss.subarray(0, 32)).toString("hex");
    const k = Buffer.from(ss.subarray(64, 96)).toString("hex");
    const n = Buffer.from(ss.subarray(96, 104)).readBigUInt64LE(0).toString();
    console.error(`== RT STEP ${label} ==`);
    console.error(`h:  ${h}`);
    console.error(`ck: ${ck}`);
    console.error(`k:  ${k}`);
    console.error(`n:  ${n}`);
}
/**
 * Runs Noise_XX_25519_ChaChaPoly_SHA256 as **responder** (the Mac side).
 * Pattern: receive msg1 (→e), send msg2 (←e,ee,s,es), receive msg3 (→s,se)
 * @param prologue Optional prologue bytes mixed into handshake hash (default: empty).
 */
export async function runHandshakeResponder(localStatic, sendFn, recvFn, prologue = Buffer.alloc(0)) {
    const state = NoiseXX_SHA256.initialize("XX", false, prologue, localStatic);
    // Payload buffers: allocate generously so non-empty payloads from the app
    // don't cause RangeError. We don't use handshake payloads in the protocol,
    // but the Dart side might include app-level data. 1 KiB is ample.
    const PAYLOAD_BUF = 1024;
    // msg1: -> e  (receive from initiator)
    const msg1 = await recvFn();
    console.error(`[remote-pi] msg1 received: ${msg1.length} bytes (expected: 32)`);
    NoiseXX_SHA256.readMessage(state, msg1, Buffer.alloc(PAYLOAD_BUF));
    _logStep("after readMessage1", state.symmetricState);
    // msg2: <- e, ee, s, es  (send to initiator)
    const msg2buf = Buffer.alloc(MSG_BUF_SIZE);
    NoiseXX_SHA256.writeMessage(state, Buffer.alloc(0), msg2buf);
    const msg2bytes = NoiseXX_SHA256.writeMessage.bytes;
    await sendFn(msg2buf.subarray(0, msg2bytes));
    console.error(`[remote-pi] msg2 sent: ${msg2bytes} bytes (expected: 96)`);
    _logStep("after writeMessage2", state.symmetricState);
    // msg3: -> s, se  (receive → handshake complete)
    const msg3 = await recvFn();
    console.error(`[remote-pi] msg3 received: ${msg3.length} bytes (expected: 64)`);
    // Noise XX msg3 must be ≥ 64 bytes: 48 (encrypted static key) + 16 (MAC of
    // empty payload). An AssertionError otherwise. Clear diagnostic if too short.
    if (msg3.length < 64) {
        const hexDump = msg3.toString("hex");
        // Decode what 45/48 bytes might indicate:
        //   48 bytes → static key encrypted (32 + 16 MAC) but NO payload MAC
        //   <48 bytes → static key may be unencrypted (32 B) + partial tag, or wrong format
        const hint = msg3.length === 48
            ? "static key encrypted OK but payload MAC (16 B) missing — call EncryptAndHash([]) after SE"
            : msg3.length >= 32
                ? `${msg3.length - 32} extra bytes after 32 B key — key may be unencrypted (no AEAD) or wrong cipher`
                : "message shorter than a 32-byte key — framing or encoding error";
        NoiseXX_SHA256.destroy(state);
        throw new Error(`handshake_failed: msg3 too short (${msg3.length} B, need ≥64 B)\n` +
            `  hint: ${hint}\n` +
            `  hex:  ${hexDump}\n` +
            `  expected structure: [encrypt(s_pk)=48 B][encrypt([])=16 B]\n` +
            `  ensure Dart calls EncryptAndHash with empty payload after SE token`);
    }
    const result = NoiseXX_SHA256.readMessage(state, msg3, Buffer.alloc(PAYLOAD_BUF));
    _logStep("after readMessage3", state.symmetricState);
    const handshakeHash = Buffer.from(state.symmetricState.subarray(HASH_OFFSET, HASH_OFFSET + HASH_LEN));
    // Capture initiator's static public key BEFORE destroy().
    // state.rs is set during readMessage of msg3 (TOK_S token).
    const remoteStaticKey = state.rs
        ? new Uint8Array(state.rs.subarray(0, 32))
        : undefined;
    NoiseXX_SHA256.destroy(state);
    if (!result)
        throw new Error("handshake_failed: split did not occur");
    return {
        tx: result.tx,
        rx: result.rx,
        safetyNumber: deriveSafetyNumber(handshakeHash),
        handshakeHash,
        remoteStaticKey,
    };
}
/**
 * Runs Noise_XX_25519_ChaChaPoly_SHA256 as **initiator** (the mobile side).
 * Exported for use in tests — production initiator is the app (Dart).
 * @param prologue Optional prologue bytes mixed into handshake hash (default: empty).
 */
export async function runHandshakeInitiator(localStatic, sendFn, recvFn, prologue = Buffer.alloc(0)) {
    const state = NoiseXX_SHA256.initialize("XX", true, prologue, localStatic);
    // msg1: -> e
    const msg1buf = Buffer.alloc(MSG_BUF_SIZE);
    NoiseXX_SHA256.writeMessage(state, Buffer.alloc(0), msg1buf);
    await sendFn(msg1buf.subarray(0, NoiseXX_SHA256.writeMessage.bytes));
    // msg2: <- e, ee, s, es
    const msg2 = await recvFn();
    NoiseXX_SHA256.readMessage(state, msg2, Buffer.alloc(0));
    // msg3: -> s, se  (handshake complete)
    const msg3buf = Buffer.alloc(MSG_BUF_SIZE);
    const result = NoiseXX_SHA256.writeMessage(state, Buffer.alloc(0), msg3buf);
    await sendFn(msg3buf.subarray(0, NoiseXX_SHA256.writeMessage.bytes));
    const handshakeHash = Buffer.from(state.symmetricState.subarray(HASH_OFFSET, HASH_OFFSET + HASH_LEN));
    NoiseXX_SHA256.destroy(state);
    if (!result)
        throw new Error("handshake_failed: split did not occur");
    return {
        tx: result.tx,
        rx: result.rx,
        safetyNumber: deriveSafetyNumber(handshakeHash),
        handshakeHash,
    };
}
//# sourceMappingURL=handshake.js.map