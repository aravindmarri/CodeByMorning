/**
 * A mistake in what the user typed or pointed at. The CLI prints the message
 * on one line and exits with 1; anything else is reported as an unexpected error.
 */
export class UserError extends Error {
}
