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
      url "https://github.com/BoringInfraCo/Campfire/releases/download/v1.38.0/campfire-darwin-arm64.tar.gz"
      sha256 "5f7de6c0428b94bb9b3b7c18525e81ca16f826b82c908271a3f800bf01db8cbc"
    end
    on_intel do
      url "https://github.com/BoringInfraCo/Campfire/releases/download/v1.38.0/campfire-darwin-x64.tar.gz"
      sha256 "1f76944b0967411b57223a6dc5888b7ce14834e209403f96fa096c467342a907"
    end
  end

  on_linux do
    on_arm do
      url "https://github.com/BoringInfraCo/Campfire/releases/download/v1.38.0/campfire-linux-arm64.tar.gz"
      sha256 "bcdd92d03c21e871f7afb8420c5c79a5f61c97ac5078ba6eb2de45ea74cf320d"
    end
    on_intel do
      url "https://github.com/BoringInfraCo/Campfire/releases/download/v1.38.0/campfire-linux-x64.tar.gz"
      sha256 "6f4fed91a98a0329a1f93f0279b01e242809e966a59f7f74bbf2c83a379dcd7e"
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
