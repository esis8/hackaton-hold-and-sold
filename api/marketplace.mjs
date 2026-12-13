import runtime from "../frontend/server/dist/marketplace.cjs";
import { dependencies } from "../scripts/marketplace-dependencies.mjs";

export default { fetch: request => runtime.handle(request, dependencies) };
