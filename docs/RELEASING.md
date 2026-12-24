# Creating a release

The first release is **0.1.0**. The [package manifest](../package.json) is the source of the application version. Keep it in sync with the lockfile using `npm version`. The Linux package and the GitHub tag use the same number.

| Item | First release |
| --- | --- |
| App and Debian package version | `0.1.0` |
| Git tag | `v0.1.0` |
| Installer | `line-linux_0.1.0_amd64.deb` |
| Checksum | `line-linux_0.1.0_amd64.deb.sha256` |

Run the commands below from the repository root on Ubuntu 24.04 amd64. Follow the [source setup](../README.md#build-from-source) first.

## 1. Prepare the repository

For a new repository, create an empty **whateverman/LineLinux** on GitHub. Leave the GitHub options for a README, license and .gitignore unchecked because those files already exist locally. Check `git remote -v` and run the following command only if you need to add the first remote.

```bash
git remote add origin https://github.com/whateverman/LineLinux.git
```

Review the [third-party notices](../THIRD_PARTY_NOTICES.md) and the [LINE icon guidelines](https://www.line.me/en/logo) before publishing. Verify that screenshots use sample data, and exclude credentials, personal messages, local paths and private browser profiles. The repository ignores `dist/`, `node_modules/`, `.env*` and logs. Review the staged files even when these exclusions are in place.

## 2. Choose a version

For the first release, keep `0.1.0`. For later releases, start from a clean working tree and run **one** of the following commands. Each updates both npm files without committing or creating a tag.

| Change | Command | Example from 0.1.0 |
| --- | --- | --- |
| Bug fixes | `npm version patch --no-git-tag-version` | 0.1.1 |
| New functionality | `npm version minor --no-git-tag-version` | 0.2.0 |
| First stable release or a future breaking change | `npm version major --no-git-tag-version` | 1.0.0 |

The packager accepts numeric `X.Y.Z` releases. Do not reuse a published tag. A higher package version lets APT recognize an upgrade.

## 3. Build and verify the installer

```bash
nvm use
npm ci --ignore-scripts
npm test
npm run build
version=$(node -p "require('./package.json').version")
file="line-linux_${version}_amd64.deb"
(cd dist && sha256sum -c "$file.sha256")
dpkg-deb --info "dist/$file"
dpkg-deb --contents "dist/$file" | less
apt-get -s install "./dist/$file"
```

The [build script](../packaging/build-deb.sh) stages only the runtime source, UI and transfer samples, installs locked production dependencies with lifecycle scripts disabled, and adds the verified Node.js runtime. It validates the launcher and runs the packaged entry point with `--version`. The build does not require sudo. The checksum verifies that the package bytes match the checksum file. The package is unsigned.

For a release smoke test, use a clean Ubuntu 24.04 amd64 desktop with a supported browser. Copy both files there, verify the checksum again, then install the package.

```bash
sudo apt install "./$file"
line-linux --version
line-linux
```

The installed version must match the tag without `v`. Check the sign-in screen, dark mode, tray close and reopen, and **Quit**. Verify launching from Applications without a source checkout or nvm. An old per-user launcher named `~/.local/share/applications/brave-127.0.0.1__linelinux-Default.desktop` takes precedence over the packaged launcher. If it points at a development checkout, back it up outside the applications directory before testing. Run `sudo apt remove line-linux` after quitting to test removal.

## 4. Push the source and tag

Review and commit the release files. For the initial commit, the following commands stage the project files explicitly.

```bash
git add .gitignore .nvmrc .github/workflows/release.yml LICENSE README.md THIRD_PARTY_NOTICES.md
git add package.json package-lock.json *.js docs packaging samples test ui
git diff --cached --stat
git diff --cached --check
version=$(node -p "require('./package.json').version")
git commit -m "Prepare LINE Linux v$version"
git push -u origin main
```

Once the intended commit is on GitHub, check that `git status --short` is empty. Tag that commit.

```bash
version=$(node -p "require('./package.json').version")
git tag -a "v$version" -m "LINE Linux v$version"
git push origin "v$version"
```

## 5. Review and publish the draft

The [release workflow](../.github/workflows/release.yml) runs on pushed `v*` tags. It checks the tag against the manifest, installs the pinned Node version, tests the project with Chrome on Ubuntu, builds the package, and verifies the extracted runtime. It needs GitHub Actions enabled and permission to write repository contents.

1. Check the [workflow run](https://github.com/whateverman/LineLinux/actions/workflows/release.yml). A push to `main` alone does not create a release.
2. Open the draft in [Releases](https://github.com/whateverman/LineLinux/releases). Review the title, changes, browser requirement, target platform, known limits and unofficial-client notice.
3. Download and test the **two assets from that draft** together. Separate builds may have different timestamps and checksums.
4. Select **Publish release** when ready. GitHub generates its own source archives. The `.deb` and its matching checksum are the additional downloads.

### Manual fallback

If Actions is disabled, select **Draft a new release** in GitHub, choose the existing tag, add the release notes, and attach both files from the same local build. If a draft already exists, edit it instead of creating another one.

Alternatively, with [GitHub CLI](https://cli.github.com/manual/gh_release_create) authenticated and the matching tag already pushed, run the following from a clean checkout of that tag after building it.

```bash
version=$(node -p "require('./package.json').version")
file="line-linux_${version}_amd64.deb"
gh release create "v$version" --repo whateverman/LineLinux --verify-tag --draft \
  --title "LINE Linux v$version" --generate-notes "dist/$file" "dist/$file.sha256"
```

## Updating the bundled runtime

The package ships its own Node.js binary, so system Node updates do not update the app. For a runtime update, change [`.nvmrc`](../.nvmrc), verify the [upstream release checksums](https://nodejs.org/en/download), and update the Linux x64 tarball SHA-256 in the build script. Rebuild, test and ship a new app version.

For a cached runtime, set `NODE_ARCHIVE` to the absolute path to the exact `node-v<version>-linux-x64.tar.xz` file. The same checksum check runs for cached downloads. npm also needs access to its registry or a populated cache.
