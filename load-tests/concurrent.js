// The same traffic as redirect.js with 200 clients at once.
import { options as shared, popularCode, visit } from "./shared.js";

export const options = shared(200);
export default () => visit(popularCode());
