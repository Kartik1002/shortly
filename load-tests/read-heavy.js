// 95% redirects, 4% link details through the API, 1% new links. Needs TOKEN.
import { createUrl, options as shared, popularCode, readUrl, visit } from "./shared.js";

export const options = shared(50);
export default function () {
  const dice = Math.random();
  if (dice < 0.95) visit(popularCode());
  else if (dice < 0.99) readUrl(popularCode());
  else createUrl();
}
