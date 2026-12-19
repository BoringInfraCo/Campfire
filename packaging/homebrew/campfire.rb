class Campfire < Formula
  desc "Shared workspace where people and their agents work together"
  homepage "https://github.com/BoringInfraCo/Campfire"
  license "Apache-2.0"
  depends_on "node@22"

  # Same checksummed GitHub Release archives as the curl installer.
  # better-sqlite3 is already compiled inside the archive. The inner
  # bin/campfire wrapper follows symlinks and then execs `node`, so the
  # outer wrapper puts Homebrew's keg-only node@22 on PATH. Install does
  # not start a service and does not report telemetry.
  on_macos do
    on_arm do
      url "https://github.com/BoringInfraCo/Campfire/releases/download/v1.37.0/campfire-darwin-arm64.tar.gz"
      sha256 "659647a96c5890e3546762053e4e3ddd56092c7723940be66e480b91fdfcc1a6"
    end
    on_intel do
      url "https://github.com/BoringInfraCo/Campfire/releases/download/v1.37.0/campfire-darwin-x64.tar.gz"
      sha256 "7555a02913ecd06a81d96c3b7404c300bfcc1f4fa461106d503a77d575660411"
    end
  end

  on_linux do
    on_arm do
      url "https://github.com/BoringInfraCo/Campfire/releases/download/v1.37.0/campfire-linux-arm64.tar.gz"
      sha256 "ced2a765ac8e337e321839e968da2b9e9c4cdb96c8fd511643a5112435937e6c"
    end
    on_intel do
      url "https://github.com/BoringInfraCo/Campfire/releases/download/v1.37.0/campfire-linux-x64.tar.gz"
      sha256 "e37ccb7f7ea8472eb2d161ca6d03792008ff7ea1bb09112168977c8705b42eef"
    end
  end

  def install
    libexec.install "bin", "lib"
    (bin/"campfire").write <<~SH
      #!/bin/sh
      export PATH="#{formula_opt_bin("node@22")}:$PATH"
      exec "#{libexec}/bin/campfire" "$@"
    SH
    chmod 0755, bin/"campfire"
  end

  test do
    assert_match version.to_s, shell_output("#{bin}/campfire --version")
  end
end
