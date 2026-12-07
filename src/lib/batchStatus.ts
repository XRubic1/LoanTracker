/**
 * Which purchase batches the daily check reads. A PROCESSED batch is always read. A batch that is still on its way
 * (Ready to purchase, Approval required, In-use, Verification required) is read too, but only when it has an amount:
 * an empty one has nothing to check. No imports: the portal-upload function uses this file as well.
 */
const normal = (status: string) => status.trim().toUpperCase().replace(/[\s_-]+/g, ' ');

/** The statuses of a batch that is not processed yet but is read once it has an amount. */
const IN_PROGRESS = ['READY TO PURCHASE', 'APPROVAL REQUIRED', 'IN USE', 'VERIFICATION REQUIRED'];

export const isProcessedBatch = (status: string) => normal(status) === 'PROCESSED';

export const isCheckableBatch = (batch: { status: string; check_amount: number }) =>
  isProcessedBatch(batch.status) || (IN_PROGRESS.includes(normal(batch.status)) && Number(batch.check_amount) > 0);
