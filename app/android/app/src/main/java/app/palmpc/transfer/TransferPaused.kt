package app.palmpc.transfer

/** Thrown when a user pause/cancel interrupts an in-flight chunk loop. */
class TransferPaused : Exception("transfer paused")
