// Redirects over many links, some more popular than others.
import { options as shared, popularCode, visit } from "./shared.js";

export const options = shared(50);
export default () => visit(popularCode());
