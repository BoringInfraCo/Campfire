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
      url "https://github.com/BoringInfraCo/Campfire/releases/download/v1.39.0/campfire-darwin-arm64.tar.gz"
      sha256 "59a8ff523b52371d383bec64dbdfd29fb591b532f4320673aaecd79482a351c1"
    end
    on_intel do
      url "https://github.com/BoringInfraCo/Campfire/releases/download/v1.39.0/campfire-darwin-x64.tar.gz"
      sha256 "0c4f4bea33c3c1c264b6185903e432acbd2992ee09dbd6f1fff788521f22bef7"
    end
  end

  on_linux do
    on_arm do
      url "https://github.com/BoringInfraCo/Campfire/releases/download/v1.39.0/campfire-linux-arm64.tar.gz"
      sha256 "08dac508056e2eec0fcca6b276802975a5339acd1f6bd489e57fa9bca71d8298"
    end
    on_intel do
      url "https://github.com/BoringInfraCo/Campfire/releases/download/v1.39.0/campfire-linux-x64.tar.gz"
      sha256 "71f4ebb09b37b6a7573aa2ec551ec271eeaa6c193fac3f732137de3be651a73c"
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
