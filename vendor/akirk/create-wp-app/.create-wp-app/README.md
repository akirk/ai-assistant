# {{plugin-name}}

A WordPress app powered by [WpApp](https://github.com/akirk/wp-app).

## Documentation and Development

- [Runtime documentation](https://github.com/akirk/wp-app/blob/main/docs/README.md): routing, templates, assets, access control, navigation, and offline support.
- [Conversion guide](https://github.com/akirk/create-wp-app/blob/main/docs/migrating-existing-apps.md): adapting an existing plugin rather than generating over it.
- [Packaging guide](https://github.com/akirk/create-wp-app/blob/main/docs/packaging.md): install production dependencies for distribution; keep generated vendor files out of the source branch.

The full guides and assistant rules live in the original repositories. Composer distributions omit development-only Markdown directories, and scaffolding removes setup files; use these upstream links when local copies are absent. Links to `main` describe current development; consult the matching Git tag for your installed release. The active runtime can come from another plugin on the site; check Settings > WP Apps for the selected provider.
