// New links with generated codes. Needs TOKEN and a high RATE_LIMIT_PRO.
import { createUrl, options as shared } from "./shared.js";

export const options = shared(20);
export default () => createUrl();
