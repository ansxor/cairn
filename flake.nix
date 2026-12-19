{
  description = "Cairn — local project hub and spatial agent workstation";
  inputs.nixpkgs.url = "github:NixOS/nixpkgs/nixos-unstable";
  outputs = { self, nixpkgs }:
    let
      system = "x86_64-linux";
      pkgs = import nixpkgs { inherit system; };
      inherit (pkgs) lib;
      bun = pkgs.stdenvNoCC.mkDerivation {
        pname = "bun";
        version = "1.5.0";
        src = pkgs.fetchurl {
          url = "https://registry.npmjs.org/@oven/bun-linux-x64/-/bun-linux-x64-1.5.0.tgz";
          hash = "sha512-D42dKQKqEJGGJ7ECSHkF8BV2M/nTP6ZJPr1p1ph3LHo79R4WPicLRDewd9O7yLRnExExNmr033YebWE8INHAPg==";
        };
        nativeBuildInputs = [ pkgs.autoPatchelfHook ];
        buildInputs = [ pkgs.stdenv.cc.cc.lib ];
        installPhase = ''
          install -Dm755 bin/bun "$out/bin/bun"
          ln -s bun "$out/bin/bunx"
        '';
        dontStrip = true;
        meta.mainProgram = "bun";
      };
      ovnfs = pkgs.stdenvNoCC.mkDerivation {
        pname = "ovnfs";
        version = "0.11.0";
        src = pkgs.fetchurl {
          url = "https://github.com/stencil-hq/ovnfs/releases/download/v0.11.0/ovnfs_0.11.0_linux_amd64.tar.gz";
          hash = "sha256-FQnQjmaURRekyq89hFzmXVvKf2c4qXc8mKOd6Dt3ldM=";
        };
        sourceRoot = ".";
        dontStrip = true;
        installPhase = ''install -Dm755 ovnfs "$out/bin/ovnfs"'';
      };
      deps = pkgs.stdenvNoCC.mkDerivation {
        name = "cairn-node-modules";
        dontUnpack = true;
        nativeBuildInputs = [ bun pkgs.cacert ];
        impureEnvVars = lib.fetchers.proxyImpureEnvVars;
        buildPhase = ''
          export HOME=$TMPDIR
          cp ${./package.json} package.json
          cp ${./bun.lock} bun.lock
          bun install --frozen-lockfile --ignore-scripts
        '';
        installPhase = ''mv node_modules "$out"'';
        dontFixup = true;
        outputHashMode = "recursive";
        outputHash = "sha256-25rEO2ylvjrhZfUxjEdyPdwt6I1VoddaGN3F4oPT28I=";
      };
      tear = pkgs.stdenvNoCC.mkDerivation {
        name = "tear-cli";
        dontUnpack = true;
        nativeBuildInputs = [ pkgs.autoPatchelfHook ];
        buildInputs = [ pkgs.stdenv.cc.cc.lib ];
        installPhase = ''install -Dm755 ${deps}/@anomaly/tear-cli-linux-x64/bin/tear "$out/bin/tear"'';
      };
      pty = pkgs.rustPlatform.buildRustPackage {
        pname = "cairn-pty";
        version = "0.1.0";
        src = ./native/cairn-pty;
        cargoLock.lockFile = ./native/cairn-pty/Cargo.lock;
        postInstall = ''mv "$out/lib/libcairn_pty.so" "$out/cairn-pty.node"'';
      };
      buildTools = [ bun pkgs.nodejs pkgs.git pkgs.jujutsu ];
      cairn = pkgs.stdenvNoCC.mkDerivation {
        pname = "cairn";
        version = "0.1.0";
        src = ./.;
        nativeBuildInputs = buildTools;
        TEAR_BIN = "${tear}/bin/tear";
        configurePhase = ''
          export HOME=$TMPDIR
          cp -r ${deps} node_modules
          chmod -R u+w node_modules
          patchShebangs node_modules
          cp ${pty}/cairn-pty.node native/cairn-pty/
        '';
        buildPhase = ''
          bun run web
          bun run bundle
        '';
        doCheck = true;
        checkPhase = ''
          bun check
          bun lint
          bun test
          bun run test:tear
          dist/cairn --help
          bun run smoke
          bun run smoke:ui
        '';
        installPhase = ''install -Dm755 dist/cairn "$out/bin/cairn"'';
        dontFixup = true;
        meta.mainProgram = "cairn";
      };
    in {
      packages.${system} = { default = cairn; inherit cairn bun ovnfs pty deps tear; };
      checks.${system} = { inherit cairn; };
      devShells.${system}.default = pkgs.mkShell {
        packages = buildTools ++ [ pkgs.cargo pkgs.rustc pkgs.rustfmt pkgs.clippy ovnfs tear ];
        TEAR_BIN = "${tear}/bin/tear";
      };
      homeManagerModules.default = { lib, ... }: {
        imports = [ ./nix/hm-module.nix ];
        programs.cairn.package = lib.mkDefault cairn;
      };
    };
}
