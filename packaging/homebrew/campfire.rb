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
      url "https://github.com/BoringInfraCo/Campfire/releases/download/v1.39.1/campfire-darwin-arm64.tar.gz"
      sha256 "1dc5f380ff0cd676b3490b0affd387c83298dd53165623d32e6e1c03f1cdefa1"
    end
    on_intel do
      url "https://github.com/BoringInfraCo/Campfire/releases/download/v1.39.1/campfire-darwin-x64.tar.gz"
      sha256 "b18033f9816562c822a5106aa64d0cc07c7be30f4c08a434e159d1f21329d249"
    end
  end

  on_linux do
    on_arm do
      url "https://github.com/BoringInfraCo/Campfire/releases/download/v1.39.1/campfire-linux-arm64.tar.gz"
      sha256 "921ddb065b11dc8c87c537ccb1006218e856bc9bb1be7b5aab4393766e508ad0"
    end
    on_intel do
      url "https://github.com/BoringInfraCo/Campfire/releases/download/v1.39.1/campfire-linux-x64.tar.gz"
      sha256 "eb3b0fd792d3a885e1e5f75ec6c75b641b8e33dda696ecac30480cb9638fd980"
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
