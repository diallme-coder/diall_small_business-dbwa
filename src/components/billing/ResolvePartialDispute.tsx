"use client";

import { useRouter } from "next/navigation";
import { resolvePartialDisputeAction } from "@/app/actions/billing";
import { ActionNotice, useActionRunner } from "@/components/forms/action-runner";
import { Button } from "@/components/ui";
import type { ActionResult } from "@/lib/action-result";

/** Staff acknowledgement after the bank closed a dispute for part of the payment. */
export function ResolvePartialDispute({ invoiceId, invoiceNumber, lossLabel }: { invoiceId: string; invoiceNumber: string; lossLabel: string }) {
  const router = useRouter();
  const { pending, result, run } = useActionRunner((action: () => Promise<ActionResult<unknown>>) => action());

  function confirmResolve() {
    if (
      window.confirm(
        `Mark the ${lossLabel} dispute loss on invoice ${invoiceNumber} as resolved? The invoice returns to paid for the amount kept; Stripe itself is not changed.`,
      )
    ) {
      run(() => resolvePartialDisputeAction({ invoiceId }), () => router.refresh());
    }
  }

  return (
    <div className="space-y-2">
      <Button type="button" variant="secondary" disabled={pending} onClick={confirmResolve}>
        Mark partial loss resolved
      </Button>
      <ActionNotice result={result} />
    </div>
  );
}
