# Third-party notices

The [MIT license](LICENSE) covers the original LINE Linux code. Bundled components and third-party artwork retain their own terms.

- **Node.js**. The Debian package includes the upstream Linux x64 executable. The runtime license and its bundled notices are installed at `/usr/share/doc/line-linux/node-LICENSE`.
- **LINEJS and npm dependencies**. The release uses the production packages pinned in [package-lock.json](package-lock.json). Their license files are included alongside the installed packages under `/usr/lib/line-linux/node_modules/`. [LINEJS](https://github.com/evex-dev/linejs) and its type definitions are MIT-licensed by Evex Developers.
- **LINE branding and content**. LINE and the unmodified app icon in `ui/line.png` belong to LY Corporation. See the [LINE app icon guidelines](https://www.line.me/en/logo). LINE sticker and emoji artwork, including images in screenshots, belongs to its respective owners. The client retrieves artwork from LINE at runtime. No sticker packs are bundled in the Debian package.

This independent project is not affiliated with or endorsed by LY Corporation.
