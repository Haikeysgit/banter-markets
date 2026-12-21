// The Stellar SDK and the signing code use Node's Buffer; browsers don't have it. Load first.
import { Buffer } from "buffer";

(globalThis as unknown as { Buffer: typeof Buffer }).Buffer ??= Buffer;
