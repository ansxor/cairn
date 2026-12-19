{ config, lib, pkgs, ... }:

let
  cfg = config.programs.cairn;
in
{
  options.programs.cairn = {
    enable = lib.mkEnableOption "cairn local project hub and spatial agent workstation";

    package = lib.mkOption {
      type = lib.types.package;
      default = pkgs.cairn;
      defaultText = lib.literalExpression "pkgs.cairn";
      description = "The cairn package to install.";
    };
  };

  config = lib.mkIf cfg.enable {
    home.packages = [ cfg.package ];
  };
}
