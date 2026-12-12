---
name: google-membership-workflows
description: Use the configured Antigravity subscription image provider when asked to generate images with a Google membership and no extra API spend.
---

For an image request that explicitly relies on the user's Google subscription, reuse `generate_image` with `imageModel` set to `{"provider":"plugin.pan-yee.antigravity.antigravity-image","id":"nano-banana-2"}`. Supply the prompt and any requested project reference images. If the user requires another model, explain which model the installed provider offers before generating.

On a login, quota, model, or bridge error, report the error and stop that generation. Do not retry with a default or separately billed provider. The Google account controls Antigravity overage billing.
