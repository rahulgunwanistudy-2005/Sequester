import { validate } from "@forge/manifest";

const result = await validate();
for (const issue of result.errors ?? []) {
  process.stderr.write(
    `${issue.level} ${issue.line}:${issue.column} ${issue.message}\n`,
  );
}
if (result.success) process.stdout.write("Forge manifest schema valid.\n");
else process.exitCode = 1;
