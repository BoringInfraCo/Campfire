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
      url "https://github.com/BoringInfraCo/Campfire/releases/download/v1.39.3/campfire-darwin-arm64.tar.gz"
      sha256 "653c06d472e53088cfd8336201c4156b8605aae72b62a6d80baa94286a12e1af"
    end
    on_intel do
      url "https://github.com/BoringInfraCo/Campfire/releases/download/v1.39.3/campfire-darwin-x64.tar.gz"
      sha256 "249255555134d98c74443559face2a6bad9768d8f6199f7b3704f8acbd6c5c54"
    end
  end

  on_linux do
    on_arm do
      url "https://github.com/BoringInfraCo/Campfire/releases/download/v1.39.3/campfire-linux-arm64.tar.gz"
      sha256 "c2eea4079a0e85c3ffe5d62d0e33fdeaaa168c05ff28c239a98eb55cbc8cfcdd"
    end
    on_intel do
      url "https://github.com/BoringInfraCo/Campfire/releases/download/v1.39.3/campfire-linux-x64.tar.gz"
      sha256 "43a02d62e1e1a684ffc22cf4ffb707c3d6cc9c208a5670e9c97092cc951358a8"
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
