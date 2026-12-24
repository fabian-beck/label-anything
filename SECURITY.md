# Security policy

## Reporting a vulnerability

Please report a vulnerability privately, through
[GitHub's private vulnerability reporting](https://github.com/fabian-beck/label-anything/security/advisories/new)
(the repository's *Security* tab → *Report a vulnerability*), not in a public issue. Say
which package and version you used, and add the input that shows the problem if you can.
Expect an answer within two weeks.

Fixes go into the latest release; older versions get none while the version is 0.x.

## What counts

The engine reads four kinds of input that may come from someone else: the problem (JSON),
SVG backgrounds, raster images and font files. For all of them, in every package:

* memory unsafety, in the C ABI and the JNI entry points above all, is a vulnerability;
* a crash (a panic, an uncaught exception that is not the documented error) and time or
  memory far beyond what the size of the input explains are errors we want to hear about,
  and vulnerabilities where they take down a service.

## What a host has to do

**A problem can name files.** `obstacles.svg.path`, a raster `source` and a font `file`
are paths the engine reads. Before you solve problems from an untrusted source:

* Rust: solve with a `NativeEnv` whose `allow_files` is `false`;
* JavaScript (`@label-anything/core`, `@label-anything/wasm`): files are read only
  through the `readFile` option; leave it out;
* the HTTP server (`label-anything serve`) reads files only while it listens on a
  loopback address, or with `--allow-files`, and never for a request from a web page (one
  with an `Origin` header);
* Python, Java and the C ABI always read the files a problem names: reject problems that
  name files (or validate the paths) before you pass them on.

**The HTTP server has no authentication** and allows requests from any origin. It is made
for the local machine and for trusted networks. It limits the size of a request
(`--max-body`), the time a client takes to send it and the problems solved at the same time
(`--workers`), but not the number of connections or the time budget a problem asks for: put
a reverse proxy in front of it for anything else.

**A problem can ask for a lot of work.** A service that solves problems of strangers
should limit the size of a problem, run solves in a process it can stop, and stop them
after a time of its own.

**Priority expressions** (`priority.terms[].expr`) are side-effect-free and safe to take
from anyone.
