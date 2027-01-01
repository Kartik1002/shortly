import { execSync } from "node:child_process";

/** Part of the Vercel build. Previews must never change the production database. */
if (process.env.VERCEL_ENV === "production") {
  execSync("npm run db:migrate", { stdio: "inherit" });
} else {
  console.log("Not a production build: migrations skipped");
}
