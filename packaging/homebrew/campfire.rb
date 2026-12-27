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
      url "https://github.com/BoringInfraCo/Campfire/releases/download/v1.39.2/campfire-darwin-arm64.tar.gz"
      sha256 "fae4b0c6460479c3128913135be9fced77952fd67a1cada1a0e7907d84455649"
    end
    on_intel do
      url "https://github.com/BoringInfraCo/Campfire/releases/download/v1.39.2/campfire-darwin-x64.tar.gz"
      sha256 "dd69229dfb7b401a4caba3d8c526bd50fecf936cec7b0c93de52c67b04a99373"
    end
  end

  on_linux do
    on_arm do
      url "https://github.com/BoringInfraCo/Campfire/releases/download/v1.39.2/campfire-linux-arm64.tar.gz"
      sha256 "77e0a0a094a902dc08cd71bb248b74d9ee20d9090694abd26384079d9a6f9bb5"
    end
    on_intel do
      url "https://github.com/BoringInfraCo/Campfire/releases/download/v1.39.2/campfire-linux-x64.tar.gz"
      sha256 "2f3cc68f2a9cded516b3fa80cc76fb851a23cde2eb566f9fa381245cf23c9f96"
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
