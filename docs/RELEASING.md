# Release procedure

Review the [local release candidates](OG-01E.md) and verify their recorded hashes before considering publication.

```sh
cd artifacts
shasum -a 256 -c SHA256SUMS
```

For a new verification build, use a temporary output directory. Existing candidates remain the artifacts referenced by their recorded checksums. The [Node packing checks](OG-01C.md) cover ESM, CommonJS and types. The [Python packaging checks](OG-01D.md) cover the wheel, sdist and clean installation.

| Gate | Required action |
| --- | --- |
| A | Verify the local implementation, artifacts and documented limitations |
| B | Obtain approval for the exact GitHub owner and repository, then create and push the repository. Enable private security reporting and run hosted CI |
| C | Obtain separate npm publication approval. Verify the intended authenticated publisher and publish the exact approved tarball |
| D | Obtain separate PyPI publication approval. Verify the intended publisher and upload the exact approved wheel and source distribution |
| E | Compare public version metadata and hashes, then install in fresh consumers by package name |

The maintainer completes registry sign-in and any required second factor directly. Run publisher identity checks only for the approved target and account. CI builds and validates local artifacts for review. Publication is a manual release step.

The public repository URL is required before adding repository, issue tracker, homepage or documentation URL metadata. If metadata changes a release candidate, rebuild, reverify and obtain approval for the new hash before publication.
