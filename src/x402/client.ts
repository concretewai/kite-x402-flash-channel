import crypto from "crypto";
import { X402PaymentRequirement, X402Receipt } from "../types";

/**
 * Parse a single `key=value` pair from a `WWW-Authenticate` challenge segment.
 *
 * Surrounding whitespace and optional double quotes are stripped from both
 * sides. Returns `undefined` when the segment does not contain a usable key.
 */
function parseKeyValuePair(part: string): { key: string; val: string } | undefined {
  const [rawKey, rawVal] = part.split("=").map((v) => v.trim().replace(/^"|"$/g, ""));
  if (!rawKey || rawVal === undefined) return undefined;
  return { key: rawKey, val: rawVal };
}

/**
 * Client-side helper for the x402 off-chain payment flow.
 *
 * Responsibilities:
 * - Parse the `WWW-Authenticate` challenge returned with HTTP 402 responses.
 * - Produce a signed receipt that satisfies a parsed challenge.
 * - Verify receipts on the payee side.
 *
 * The instance is bound to a single payer account. The private key is used as
 * the HMAC secret when signing receipts and should never be logged or exported.
 */
export class X402PaymentHandler {
  private readonly privateKey: string;
  public readonly accountAddress: string;

  /**
   * @param privateKey Secret key used to sign generated receipts (HMAC-SHA256).
   * @param accountAddress Payer address recorded on every generated receipt.
   */
  constructor(privateKey: string, accountAddress: string) {
    this.privateKey = privateKey;
    this.accountAddress = accountAddress;
  }

  /**
   * Parse a `WWW-Authenticate` header from an HTTP 402 Payment Required response.
   *
   * The header is expected to be a comma-separated list of `key=value` pairs,
   * e.g. `x402 payee=0xabc, amount=1000, token=0xdef, nonce=n1, expiry=1700000000000`.
   * Values may be optionally wrapped in double quotes.
   *
   * Defaults applied when the header omits them:
   * - `scheme`: `"x402"`
   * - `chainId`: `2368`
   * - `network`: `"kite-testnet"`
   *
   * Recognized keys: `payee`, `amount`, `token` (mapped to `tokenAddress`),
   * `nonce`, and `expiry` (parsed as a base-10 integer). Unknown keys are ignored.
   *
   * @param headerValue Raw value of the `WWW-Authenticate` header.
   * @returns The parsed payment requirement. Fields absent from the header are
   *   left undefined (aside from the defaults listed above).
   */
  public parseChallenge(headerValue: string): X402PaymentRequirement {
    const parts = headerValue.split(",").map((s) => s.trim());
    const result: Partial<X402PaymentRequirement> = {
      scheme: "x402",
      chainId: 2368,
      network: "kite-testnet",
    };

    for (const part of parts) {
      const pair = parseKeyValuePair(part);
      if (!pair) continue;
      const { key, val } = pair;
      if (key === "payee") result.payee = val;
      if (key === "amount") result.amount = BigInt(val);
      if (key === "token") result.tokenAddress = val;
      if (key === "nonce") result.nonce = val;
      if (key === "expiry") result.expiry = parseInt(val, 10);
    }

    return result as X402PaymentRequirement;
  }

  /**
   * Generate a signed cryptographic receipt satisfying an x402 challenge.
   *
   * A random `receiptId` is created and the signature is an HMAC-SHA256 over
   * the payload `${receiptId}:${payer}:${payee}:${amount}:${nonce}:${timestamp}`,
   * keyed by the handler's private key. The current timestamp is recorded on the
   * receipt so the payee can evaluate freshness.
   *
   * @param req The payment requirement obtained from {@link parseChallenge}.
   * @returns A receipt containing the payer address, payee, amount, signature,
   *   and creation timestamp.
   */
  public generateReceipt(req: X402PaymentRequirement): X402Receipt {
    const receiptId = `rcpt_${crypto.randomBytes(12).toString("hex")}`;
    const timestamp = Date.now();
    const digestPayload = `${receiptId}:${this.accountAddress}:${req.payee}:${req.amount}:${req.nonce}:${timestamp}`;
    const signature = crypto.createHmac("sha256", this.privateKey).update(digestPayload).digest("hex");

    return {
      receiptId,
      payer: this.accountAddress,
      payee: req.payee,
      amount: req.amount,
      signature,
      timestamp,
    };
  }

  /**
   * Verify a receipt against the original payment requirement on the payee side.
   *
   * The check rejects the receipt when:
   * - the receipt payee does not match the requirement payee (case-insensitive),
   * - the receipt amount is less than the required amount, or
   * - the requirement's `expiry` has passed.
   *
   * Note: this method currently only confirms that a non-empty signature is
   * present; it does not recompute the HMAC. Callers requiring full
   * cryptographic verification should perform that check separately.
   *
   * @param receipt The receipt produced by the payer.
   * @param req The original payment requirement used to validate the receipt.
   * @returns `true` if the receipt passes the checks above, otherwise `false`.
   */
  public verifyReceipt(receipt: X402Receipt, req: X402PaymentRequirement): boolean {
    if (receipt.payee.toLowerCase() !== req.payee.toLowerCase()) return false;
    if (receipt.amount < req.amount) return false;
    if (Date.now() > req.expiry) return false;
    return Boolean(receipt.signature && receipt.signature.length > 0);
  }
}
