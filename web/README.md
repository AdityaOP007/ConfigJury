# Website

Shows the real settings file with a verdict on each tested line. Click a line to see why.
On the page "Tests" you can start a test yourself and watch it. With the picker at the top you choose the
project. The sample shop has its original pages, and [every other app](../projects/README.md) has a page with its lines and its tests.

```
pnpm run site        # live, with the API, the worker and the results database
pnpm run site:demo   # saved results only
pnpm run export      # save the results again for the demo
pnpm run site:test   # all tests of the API and the website
```

## The demo

`demo/data/` holds the API's own answers as JSON files. Because they have the same shape, the
website is the same in both modes. The export gives identical files for identical results, and
stops if something looks like a secret. `site:demo` builds the folder `web/dist-demo`, which
any simple file host can serve, also inside a subfolder.

After new results, run `pnpm run export`. A test fails if the saved files are old.

### Putting it online with Vercel

`vercel.json` in this folder has the build command and the output folder. Three settings can only be made on Vercel:

- **Root Directory: `web`.** This matters. With the whole repository as root, Vercel would turn the files in `api/` into
  public server functions. With `web`, it publishes plain files and nothing else.
- **`ENABLE_EXPERIMENTAL_COREPACK` = `1`** as an environment variable, so that it uses the pnpm version of this project.
- **Access to System Environment Variables: on.** LinkedIn needs the full address of the preview picture, and the build
  learns its address from `VERCEL_PROJECT_PRODUCTION_URL`. Without it, the demo works but a shared link has no picture.

The preview picture `demo/preview.png` is a real screenshot of the main page. Take a new one when the verdicts change.

## Starting tests

- **Quick look:** one round, 3 to 5 minutes. It shows a difference and never a verdict.
- **Full test:** ten rounds with three copies each, about 40 to 80 minutes, with a verdict by [rules version 4](../runner/VERDICT-RULES-V4.md).
  A round is done again once if the laptop's disk or CPU was busy, so it can take longer.

The demo has neither. Its build leaves out the folder `src/tests`, so there is no button and no code
for it, and its file server has no such address. Its only link to another website opens the code on GitHub.

## Tests

Every number in the tables, and every number a screen reader gets from the charts, is compared
with the CSV files and the written reports. They were made before this website, so it is not
compared with itself. Other tests cover the database being off, keyboard use, phone size, light
and dark mode, and accessibility rules.

## Decisions in simple words

- **Why show the file and not a dashboard?** The question is about a line. So the line is what
  you click.
- **Why an icon and a word on each colour?** Some people cannot tell the colours apart.
- **Why the difference and not two bars?** The rules judge the difference from the normal copy.
  The chart shows exactly what was judged, with the limit in the same picture.
- **Why two marks for an old verdict?** "Out of date, test again" means that the app changed. "Judged by earlier
  rules" means that only our rules are newer, which is no fault of the verdict, so it is said calmly. Neither counts for a suggestion.
- **Why hollow marks?** Noisy rounds count, but you should be able to see them.
- **Why no chart library?** Two small charts need little code, and keyboard use, phone size and
  labels stay under control.
- **Why is the page name after a `#` in the address?** Then the demo works on any file host,
  without special rules.
- **Why these fonts?** Atkinson Hyperlegible was made for people with weak sight: `1`, `l` and
  `I` look different. That also helps in a settings file. The fonts are part of the website, so
  it asks no other server for anything.
