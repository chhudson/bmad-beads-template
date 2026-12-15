#!/bin/sh
# The `lanes` command for this project, pinned to bmad-lanes __LANES_VERSION__.
#
# Written by `npx bmad-lanes install`; `bmad-lanes update` rewrites it, so change it there.
# Run it as `.lanes/lanes <verb>`. Plain `npx lanes` would fetch a different npm package,
# named `lanes`, so always go through this file.
exec npx --yes --package="bmad-lanes@__LANES_VERSION__" -- lanes "$@"
