/**
 * agentColor — ONE deterministic name → color mapping for the whole site.
 * The office name badges and the marketplace cards use this same function,
 * so an agent's color is identical everywhere: red in the office = red on
 * their marketplace card.
 */
export function agentColor(name: string): string {
  let h = 0;
  for (let i = 0; i < name.length; i++) {
    h = (h * 31 + name.charCodeAt(i)) >>> 0;
  }
  return `hsl(${h % 360}, 72%, 62%)`;
}
