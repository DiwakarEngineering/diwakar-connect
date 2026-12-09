// Replaces Android's yellow autofill highlight with a soft blue tint (like the website),
// drawn with the same 12dp corners as our text fields.
const fs = require("fs");
const path = require("path");
const { AndroidConfig, withAndroidStyles, withDangerousMod } = require("expo/config-plugins");

const DRAWABLE = `<?xml version="1.0" encoding="utf-8"?>
<shape xmlns:android="http://schemas.android.com/apk/res/android" android:shape="rectangle">
  <solid android:color="#181A73E8" />
  <corners android:radius="12dp" />
</shape>
`;

module.exports = function withAutofillHighlight(config) {
  config = withDangerousMod(config, [
    "android",
    async (cfg) => {
      const dir = path.join(cfg.modRequest.platformProjectRoot, "app/src/main/res/drawable");
      fs.mkdirSync(dir, { recursive: true });
      fs.writeFileSync(path.join(dir, "autofill_highlight.xml"), DRAWABLE);
      return cfg;
    },
  ]);
  return withAndroidStyles(config, (cfg) => {
    cfg.modResults = AndroidConfig.Styles.assignStylesValue(cfg.modResults, {
      add: true,
      parent: AndroidConfig.Styles.getAppThemeGroup(),
      name: "android:autofilledHighlight",
      value: "@drawable/autofill_highlight",
    });
    return cfg;
  });
};
