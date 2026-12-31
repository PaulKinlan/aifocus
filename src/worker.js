// Production/staging Worker entrypoint for `npx wrangler deploy -c wrangler.worker.toml`.
import { STATIC_HEADER_RULES } from "./headers-rules.generated.js";
import { createWorkerHandler } from "./worker-core.js";

export default createWorkerHandler(STATIC_HEADER_RULES);
