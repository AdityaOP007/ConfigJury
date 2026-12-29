# Trying the README from a fresh clone

On 27 December 2026 we cloned the project into an empty folder and followed the README, with a second,
temporary cluster and results database. Both were deleted afterwards. It was the same laptop, so Docker already had
some of the images: on a new computer the downloads take longer.

| Step | Result |
| --- | --- |
| `pnpm install`, `pnpm run site:demo` | The saved results open in the browser. No Docker needed. |
| `pnpm run setup` | The cluster was ready after 26 seconds. |
| `node scripts/saved-results.mjs load` | The website shows the real results. |
| `pnpm run app check sample-shop` | Passed after 5 minutes. |
| `pnpm run site`, then a quick look | Finished after 3 minutes: a difference, and no verdict, as it should be. |

## Problems we found, and what we did

1. **A lost download was not noticed.** The internet connection failed for a moment during `pnpm install`. pnpm skipped one
   program without an error, and the type check failed later. Running `pnpm install` again repairs it. The README says so now.
2. **A file was missing in Git.** Our rule that ignores `.env` files also hid `service/.env.example` of the ForgeFlow project.
   A fresh clone was therefore not exactly what we had tested. The file has only example values. It is in Git now.
3. **The website did not say how to get a results database.** It only said that one step is missing. It now names the command.
4. **Another computer's check was accepted.** The saved results contain our passed checks. With them, a new user could have started
   a test without proving that the internet block works on their own computer. Such a check no longer allows any test.
5. **Two tests knew only one cluster name.** They failed in a second clone. They now use the name of their own clone.
6. **`pnpm run deploy` was listed as a needed step.** It is not: tests make their own copies. The quick start is shorter now.
