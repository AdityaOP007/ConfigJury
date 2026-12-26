# Website

Shows the real settings file with a verdict on each tested line. Click a line to see why.

```
pnpm run site        # live, with the API and the results database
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
- **Why hollow marks?** Noisy rounds count, but you should be able to see them.
- **Why no chart library?** Two small charts need little code, and keyboard use, phone size and
  labels stay under control.
- **Why is the page name after a `#` in the address?** Then the demo works on any file host,
  without special rules.
- **Why these fonts?** Atkinson Hyperlegible was made for people with weak sight: `1`, `l` and
  `I` look different. That also helps in a settings file. The fonts are part of the website, so
  it asks no other server for anything.
