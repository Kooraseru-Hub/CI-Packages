# Publication configuration contracts

The JSON Schema Draft 2020-12 contracts in the owning packages are canonical. Consumers may copy them into `schemas/publishing/` for offline validation and editor completion, pinning the package revision. Configuration declares intent, content contains authored material, and state records remote operations. Secrets are never configuration.

A null destination permits authoring before a remote resource exists. It does not authorize creation or publication. Current native draft and update transports still require an existing topic or asset. New-topic composer support and general reply discovery are separate implementation tasks. The DevForum seed is a migration-only bootstrap snapshot; it is not a destination configuration. The existing delivery fields preserve compatibility with the current receipt store.

For releases, `content` is the topic's local content directory. The release publisher discovers `replies/<tag>.md` beneath that directory; explicit legacy `announcementFiles` entries remain supported. Native draft creation treats a matching already-published reply as a no-op.
