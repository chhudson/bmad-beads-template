import type { Claim, FailureReason, GateCheck, RefusalReason } from "./contract.ts";

/** The verb was understood and declined (exit 3). Nothing changed. */
export class Refused extends Error {
  readonly reason: RefusalReason;
  readonly holder: Claim | undefined;
  readonly checks: GateCheck[] | undefined;

  constructor(reason: RefusalReason, message: string, extra: { holder?: Claim; checks?: GateCheck[] } = {}) {
    super(message);
    this.reason = reason;
    this.holder = extra.holder;
    this.checks = extra.checks;
  }
}

/** The verb could not run: bad input, an unexpected tool result, or no remote. */
export class Failed extends Error {
  readonly reason: FailureReason;

  constructor(reason: FailureReason, message: string) {
    super(message);
    this.reason = reason;
  }
}
