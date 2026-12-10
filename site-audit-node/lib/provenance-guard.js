/**
 * ProvenanceGuard for Open Agentic Web / nsDeploy Runtimes (MIT License)
 *
 * Captures both local website_* tool receipts AND remote partner agent_result
 * spans emitted on TraceBus (avoiding runner.js's 240-char resultPreview truncation).
 * Deterministically verifies whether VINs, NHTSA campaign IDs, and verdicts in the
 * front agent's final reply actually appear in tool/partner evidence from that turn.
 */

export class ProvenanceGuard {
  /**
   * @param {{ frontMan?: string, topOrigin?: string }} [options]
   */
  constructor(options = {}) {
    this.frontMan = options.frontMan || "";
    this.topOrigin = options.topOrigin || "";
    this.turnReceipts = [];
    this.turnRemoteResults = [];
    this.turnToolCalls = [];
    this.lastVerification = null;
    this.listeners = new Set();
  }

  /**
   * Clear per-turn captured receipts when a new turn starts.
   */
  resetTurn() {
    this.turnReceipts = [];
    this.turnRemoteResults = [];
    this.turnToolCalls = [];
  }

  /**
   * Record a full untruncated local action receipt.
   *
   * @param {string} toolName
   * @param {object} args
   * @param {object} result
   */
  recordReceipt(toolName, args, result) {
    this.turnReceipts.push({
      tool: toolName,
      args,
      result,
      recordedAt: new Date().toISOString(),
    });
  }

  /**
   * Subscribe to an nsDeploy TraceBus instance to track turns, tool calls,
   * remote partner agent_result payloads (untruncated), and final front-agent replies.
   *
   * @param {EventTarget} traceBus
   * @returns {() => void} Unsubscribe callback
   */
  attachTraceBus(traceBus) {
    const handler = (event) => {
      const ev = event?.detail;
      if (!ev) return;

      if (ev.phase === "start" && ev.kind === "run") {
        this.resetTurn();
        return;
      }

      if (ev.phase === "end" && ev.kind === "tool") {
        this.turnToolCalls.push({
          tool: ev.tool,
          origin: ev.origin,
          status: ev.status || "ok",
          resultPreview: ev.resultPreview || "",
        });
        return;
      }

      if (ev.phase === "note" && ev.kind === "agent_result") {
        const isTopFrontAgent =
          (this.frontMan && ev.agent === this.frontMan) &&
          (!this.topOrigin || !ev.origin || ev.origin === this.topOrigin);

        if (!isTopFrontAgent && ev.text) {
          // Remote partner or specialist agent result: capture full untruncated text.
          this.turnRemoteResults.push({
            agent: ev.agent || "partner",
            origin: ev.origin || "",
            network: ev.network || "",
            text: String(ev.text),
          });
          return;
        }

        if (isTopFrontAgent || !this.frontMan) {
          this.lastVerification = this.verifyResponse(ev.text || "");
          for (const cb of this.listeners) {
            try {
              cb(this.lastVerification);
            } catch {
              // Listener errors must never disrupt runtime tracing.
            }
          }
        }
      }
    };

    traceBus.addEventListener("event", handler);
    return () => traceBus.removeEventListener("event", handler);
  }

  /**
   * Register a callback invoked whenever a front-agent reply is verified.
   *
   * @param {(report: object) => void} listener
   * @returns {() => void}
   */
  onVerified(listener) {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  /**
   * Extract verifiable automotive tokens (17-char VINs, NHTSA campaign IDs, verdict tags)
   * from arbitrary text.
   *
   * @param {string} text
   */
  static extractClaims(text) {
    const raw = String(text || "");
    const vins = Array.from(new Set(raw.toUpperCase().match(/\b[A-HJ-NPR-Z0-9]{17}\b/g) || []));
    const campaigns = Array.from(new Set(raw.toUpperCase().match(/\b\d{2}[VEC]\d{6}\b/g) || []));
    const verdicts = Array.from(
      new Set(raw.toUpperCase().match(/\b(?:VERIFIED_CLEAN|CLAIM_MISMATCH|CAUTION_TELEMETRY|LOW_CONCERN|MODERATE_CONCERN|HIGH_CONCERN)\b/g) || [])
    );
    return { vins, campaigns, verdicts };
  }

  /**
   * Verify a final assistant reply against all captured local receipts,
   * remote partner agent_result texts, and tool spans from the current turn.
   *
   * @param {string} replyText
   * @param {{ receipts?: Array, remoteResults?: Array, toolCalls?: Array }} [overrideEvidence]
   * @returns {object}
   */
  verifyResponse(replyText, overrideEvidence = null) {
    const receipts = overrideEvidence?.receipts ?? this.turnReceipts;
    const remoteResults = overrideEvidence?.remoteResults ?? this.turnRemoteResults;
    const toolCalls = overrideEvidence?.toolCalls ?? this.turnToolCalls;

    const claims = ProvenanceGuard.extractClaims(replyText);
    const hasClaims = claims.vins.length > 0 || claims.campaigns.length > 0 || claims.verdicts.length > 0;
    const toolOrRemoteCount = receipts.length + remoteResults.length + toolCalls.length;

    const corpus = [
      JSON.stringify(receipts),
      remoteResults.map((r) => r.text).join("\n"),
      toolCalls.map((t) => `${t.tool} ${t.resultPreview}`).join("\n"),
    ]
      .join("\n")
      .toUpperCase();

    if (!hasClaims && toolOrRemoteCount === 0) {
      return {
        status: "NO_TOOLS_CALLED",
        summary: "Conversational reply (no vehicle identifiers or NHTSA claims asserted).",
        verifiedTokens: [],
        ungroundedTokens: [],
        sourcesCount: 0,
      };
    }

    if (hasClaims && toolOrRemoteCount === 0) {
      const ungrounded = [...claims.vins, ...claims.campaigns, ...claims.verdicts];
      return {
        status: "UNVERIFIED_CLAIMS",
        summary: `Reply asserted ${ungrounded.length} claim(s) without calling any verification tool or peer node.`,
        verifiedTokens: [],
        ungroundedTokens: ungrounded,
        sourcesCount: 0,
      };
    }

    const verifiedTokens = [];
    const ungroundedTokens = [];

    for (const token of [...claims.vins, ...claims.campaigns, ...claims.verdicts]) {
      if (corpus.includes(token)) {
        verifiedTokens.push(token);
      } else {
        ungroundedTokens.push(token);
      }
    }

    if (ungroundedTokens.length > 0) {
      return {
        status: "HALLUCINATION_DETECTED",
        summary: `Model cited ${ungroundedTokens.length} identifier(s)/verdict(s) absent from tool & peer receipts: ${ungroundedTokens.join(", ")}.`,
        verifiedTokens,
        ungroundedTokens,
        sourcesCount: toolOrRemoteCount,
      };
    }

    return {
      status: "GROUNDED",
      summary:
        verifiedTokens.length > 0
          ? `All ${verifiedTokens.length} cited VIN/campaign/verdict token(s) verified against ${toolOrRemoteCount} tool/peer receipt(s).`
          : `Grounded across ${toolOrRemoteCount} tool/peer receipt(s).`,
      verifiedTokens,
      ungroundedTokens: [],
      sourcesCount: toolOrRemoteCount,
    };
  }
}

