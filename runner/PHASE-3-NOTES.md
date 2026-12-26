# Notes for Phase 3

Written after Phase 2. Phase 3A did all of this: see the [results](REPORT-3A.md). The
sudden crash does depend on the moment too.

## Vary the moment of the failure

Phase 2 showed that a tenth of a second can decide between 1 second of outage and none. A test that always fails the app at the same moment can therefore
give the same misleading answer every time. In Phase 3:

1. **Vary the deletion moment across at least one full second**, because the
   new pod is reported ready on a one-second beat ([details](REPORT.md#the-timing-question)).
2. **Use the same moments for the normal copy and the test copy**, so the comparison
   is fair.
3. **Record each moment** with the run.
4. **Repeat** the runs.

One run also had an outage of about 4 seconds, probably because the readiness probe
runs only every 5 seconds. Whether the sudden crash depends on the moment too has not
been tested. Varying the moment there as well would show it.
