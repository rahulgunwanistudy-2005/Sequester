import { readdirSync, readFileSync } from "node:fs";

const matches = readdirSync("static/app", { recursive: true })
  .filter((file) => !file.startsWith("dist/") && /\.(css|tsx|html)$/.test(file))
  .filter((file) =>
    /#[a-f\d]{3,8}\b/i.test(readFileSync(`static/app/${file}`, "utf8")),
  );
if (matches.length)
  throw new Error(`Use Atlassian color tokens in ${matches.join(", ")}`);
