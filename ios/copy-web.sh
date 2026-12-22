#!/bin/sh
# Build step: the web app from this repo goes into the app as it is.
set -e
repo="$SRCROOT/.."
web="$TARGET_BUILD_DIR/$UNLOCALIZED_RESOURCES_FOLDER_PATH/web"
rm -rf "$web"
mkdir -p "$web/icons"
cp "$repo/index.html" "$repo/manifest.json" "$web/"
cp -R "$repo/vendor" "$repo/data" "$web/"
cp "$repo"/icons/icon-*.png "$web/icons/"
