const alphabet = "0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZ-. $/+%";
const body = /^[A-Z][A-Z0-9]{3}[A-Z0-9]{1,18}\d$/;

// FDA-style HIBC DIs omit the carrier sentinel and check character.
// For a complete printed primary symbol, validate the supplied check character.
export function readHibc(value: string): string | undefined {
  const text = value.trim().toUpperCase();
  if (!text.startsWith("+")) return body.test(text) ? text : undefined;
  const primary = text.slice(1, -1);
  if (!body.test(primary)) return;
  const remainder =
    [...text.slice(0, -1)].reduce(
      (sum, character) => sum + alphabet.indexOf(character),
      0,
    ) % 43;
  return alphabet[remainder] === text.at(-1) ? primary : undefined;
}

export const hibcKey = (di: string) => "HIBC:" + di;
