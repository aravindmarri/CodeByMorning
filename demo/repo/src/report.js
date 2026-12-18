// Known bug: negative totals should be shown in parentheses, like (12.50).
export function formatTotal(amount) {
  return amount.toFixed(2);
}
