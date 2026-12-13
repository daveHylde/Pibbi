/**
 * Assembles Noise_XX_25519_ChaChaPoly_SHA256 using noise-protocol's
 * createHandshake factory with a plugged-in SHA-256 hash module.
 *
 * The default noise-protocol uses BLAKE2b — incompatible with the Dart side
 * which needs a zero-dependency SHA-256 path.
 */
import { createHash, createHmac } from "node:crypto";
import { createRequire } from "node:module";
import Noise from "noise-protocol";
// Resolve sodium-universal through noise-protocol's dependency tree.
// sodium-universal is not hoisted into pi-extension's own node_modules.
const _reqNoise = createRequire(import.meta.resolve("noise-protocol"));
// Internal noise-protocol factories (CJS modules, no TS types)
const _createDH = _reqNoise("noise-protocol/dh");
const _createCipher = _reqNoise("noise-protocol/cipher");
const _createCipherState = _reqNoise("noise-protocol/cipher-state");
const _createSymmetricState = _reqNoise("noise-protocol/symmetric-state");
const _sm = _reqNoise("sodium-universal/crypto_scalarmult");
// ── SHA-256 hash module ──────────────────────────────────────────────────────
// With SHA-256: symmetricState layout = [ck(32), h(32), cipher_state(40)]
// The handshake hash h is at bytes [32..64] in state.symmetricState.
export const HASH_OFFSET_SHA256 = 32;
export const HASH_LEN_SHA256 = 32;
const _tempHK = Buffer.alloc(32);
const _B = [Buffer.from([0x01]), Buffer.from([0x02]), Buffer.from([0x03])];
function _hash(out, data) {
    const h = createHash("sha256");
    for (const d of data)
        h.update(d);
    out.set(h.digest());
}
function _hmac(out, key, parts) {
    const h = createHmac("sha256", key);
    for (const p of parts)
        h.update(p);
    out.set(h.digest());
}
function _hkdf(out1, out2, out3, ck, ikm) {
    _hmac(_tempHK, ck, [ikm]);
    _hmac(out1, _tempHK, [_B[0]]);
    _hmac(out2, _tempHK, [out1, _B[1]]);
    if (out3 != null)
        _hmac(out3, _tempHK, [out2, _B[2]]);
    _tempHK.fill(0);
}
const _sha256Hash = {
    HASHLEN: 32,
    BLOCKLEN: 64,
    ALG: "SHA256",
    hash: _hash,
    hkdf: _hkdf,
};
// ── DH wrapper with test key-injection hook ───────────────────────────────────
let _nextEph = null;
/**
 * Test-only: makes the NEXT internal ephemeral `generateKeypair` call use
 * the provided fixed keys instead of random ones. Consumes after one use.
 * Required to reproduce official Noise test vectors.
 */
export function setNextEphemeralForTest(pk, sk) {
    _nextEph = { pk: Buffer.from(pk), sk: Buffer.from(sk) };
}
const _baseDH = _createDH();
const _patchedDH = {
    ..._baseDH,
    generateKeypair(pk, sk) {
        if (_nextEph) {
            pk.set(_nextEph.pk);
            sk.set(_nextEph.sk);
            _nextEph = null;
        }
        else {
            _baseDH.generateKeypair(pk, sk);
        }
    },
};
// ── Assembles the full Noise_XX_25519_ChaChaPoly_SHA256 instance ─────────────
const _cipher = _createCipher();
const _cipherState = _createCipherState({ cipher: _cipher });
const _symmetricState = _createSymmetricState({
    hash: _sha256Hash,
    cipherState: _cipherState,
});
export const NoiseXX_SHA256 = Noise.createHandshake({
    dh: _patchedDH,
    hash: _sha256Hash,
    cipher: _cipher,
    cipherState: _cipherState,
    symmetricState: _symmetricState,
});
// ── Key-building utility ─────────────────────────────────────────────────────
/**
 * Builds a noise-protocol keypair from a raw 32-byte X25519 private scalar.
 * Computes the public key via X25519 base-point multiplication.
 */
export function keypairFromRawSk(rawSk) {
    const kp = NoiseXX_SHA256.keygen(); // sodium-allocated buffers of correct size
    kp.secretKey.set(Buffer.from(rawSk));
    _sm.crypto_scalarmult_base(kp.publicKey, kp.secretKey);
    return kp;
}
//# sourceMappingURL=noise-sha256.js.map