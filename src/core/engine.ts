import crypto from "crypto";
import { AgentConfig, ExecutionRecord, X402Receipt } from "../types";
import { X402PaymentHandler } from "../x402/client";

/**
 * X402FlashChannel
 * Instant Bidirectional Off-Chain Micro-Payment Channels with Instant Settlement.
 *
 * Coordinates off-chain micro-payment operations for a single agent on the Kite
 * Network (chainId: 2368). Each operation is hashed into a deterministic payload
 * digest and stored as an {@link ExecutionRecord}. Records are marked
 * `VERIFIED` when an {@link X402Receipt} is supplied at processing time and
 * `PENDING` otherwise, allowing instant settlement to be tracked without
 * blocking on-chain confirmation.
 */
export class X402FlashChannel {
  private readonly config: AgentConfig;
  private readonly records: Map<string, ExecutionRecord> = new Map();
  private readonly paymentHandler: X402PaymentHandler;

  /**
   * Creates a new channel bound to the given agent configuration.
   *
   * @param config - Agent configuration, including `agentId` and `accountAddress`.
   * @param privateKey - Private key used to sign x402 payment requests.
   */
  constructor(config: AgentConfig, privateKey: string) {
    this.config = config;
    this.paymentHandler = new X402PaymentHandler(privateKey, config.accountAddress);
  }

  /**
   * Logs channel initialization for the configured agent on the Kite Network.
   * Safe to call once at startup; does not allocate records or open channels.
   */
  public initialize(): void {
    console.log(`[X402FlashChannel] Initialized for agent ${this.config.agentId} on Kite Network (chainId: 2368)`);
  }

  /**
   * Processes a single off-chain operation and persists its execution record.
   *
   * The payload is serialized and hashed with SHA-256 to produce a stable
   * `payloadDigest`. If a receipt is provided, the record is immediately marked
   * `VERIFIED`; otherwise it is stored as `PENDING` until settlement completes.
   *
   * @param payload - Non-null, non-array, non-empty object describing the operation.
   * @param receipt - Optional x402 receipt proving payment for this operation.
   * @returns The newly created {@link ExecutionRecord}.
   * @throws {TypeError} If `payload` is null, not an object, an array, or empty.
   */
  public processOperation(payload: Record<string, unknown>, receipt?: X402Receipt): ExecutionRecord {
    // Guard against null/undefined/array payloads so the digest is always derived from a real object.
    if (payload === null || typeof payload !== "object" || Array.isArray(payload)) {
      throw new TypeError("[X402FlashChannel] processOperation requires a non-null object payload");
    }

    // Reject empty payloads: a digest of "{}" carries no meaningful operation data.
    if (Object.keys(payload).length === 0) {
      throw new TypeError("[X402FlashChannel] processOperation requires a non-empty payload object");
    }

    const id = `op_${crypto.randomBytes(8).toString("hex")}`;
    const payloadStr = JSON.stringify(payload);
    const digest = crypto.createHash("sha256").update(payloadStr).digest("hex");

    const record: ExecutionRecord = {
      id,
      status: receipt ? "VERIFIED" : "PENDING",
      timestamp: Date.now(),
      payloadDigest: digest,
      receipt,
    };

    this.records.set(id, record);
    return record;
  }

  /**
   * Looks up a previously processed operation by its record id.
   *
   * @param id - The record identifier returned by {@link processOperation}.
   * @returns The matching record, or `undefined` if no such record exists.
   */
  public getRecord(id: string): ExecutionRecord | undefined {
    return this.records.get(id);
  }

  /**
   * Returns aggregate counters across all records held by this channel.
   *
   * @returns An object with `totalRecords` (all stored records) and
   * `verifiedCount` (records whose status is `VERIFIED`).
   */
  public getStats(): { totalRecords: number; verifiedCount: number } {
    let verified = 0;
    for (const rec of this.records.values()) {
      if (rec.status === "VERIFIED") verified++;
    }
    return { totalRecords: this.records.size, verifiedCount: verified };
  }
}
