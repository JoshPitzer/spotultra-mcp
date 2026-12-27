import { appendFileSync, readFileSync } from "node:fs";

const [state, calls, ...args] = process.argv.slice(2);
appendFileSync(calls, `${JSON.stringify(args)}\n`);
const { failure, failures = {}, claims } = JSON.parse(readFileSync(state, "utf8"));
const scope = args[args.indexOf("--scope") + 1];
const problem = failure ?? failures[scope];
if (problem !== undefined) {
  process.stderr.write(problem);
  process.exit(1);
}
const encoded = Buffer.from(JSON.stringify(claims)).toString("base64url");
process.stdout.write(JSON.stringify({ accessToken: `header.${encoded}.${Buffer.from(scope).toString("base64url")}`, tokenType: "Bearer" }));
