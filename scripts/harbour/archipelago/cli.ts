import { resolve } from "node:path";
import { parseArgs } from "node:util";
import { checkStage, compile, installStage } from "./stage";

async function main() {
  const { values } = parseArgs({ options: {
    build: { type: "boolean" }, check: { type: "boolean" }, publish: { type: "boolean" }, rollback: { type: "boolean" },
    out: { type: "string" }, stage: { type: "string" },
  } });
  const modes = [values.build, values.check, values.publish, values.rollback];
  const path = values.build ? values.out : values.stage;
  if (modes.filter(Boolean).length !== 1 || !path || (values.build ? values.stage : values.out))
    throw Error("Use --build --out <empty directory> or --check|--publish|--rollback --stage <directory>");
  const dir = resolve(path);
  if (values.build) console.log(JSON.stringify(await compile(dir), null, 2));
  else if (values.check) console.log(JSON.stringify(await checkStage(dir), null, 2));
  else {
    await installStage(dir, !!values.rollback);
    console.log(values.rollback ? "Restored previous world" : "Published staged world");
  }
}

main().catch(error => { console.error(error); process.exitCode = 1; });
