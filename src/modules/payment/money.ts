/** 20000 piasters → "200.00". Whole numbers only, no floating-point money. */
export function formatEgp(piastres: number): string {
  const pounds = Math.floor(piastres / 100);
  const rest = String(piastres % 100).padStart(2, '0');
  return `${pounds}.${rest}`;
}
