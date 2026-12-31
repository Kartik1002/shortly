// One link receives 90% of all visits.
import { codeAt, options as shared, popularCode, visit } from "./shared.js";

export const options = shared(50);
export default () => visit(Math.random() < 0.9 ? codeAt(0) : popularCode());
