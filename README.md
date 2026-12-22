# Blockyard

A Minecraft server panel for CasaOS. One app runs as many servers as you have memory for.

- **Server types:** Paper, Fabric, NeoForge, Forge, Purpur and Vanilla. The right Java version downloads by itself.
- **Import:** bring in a whole existing server from a `.zip` or `.tar.gz`. Its type and version are detected.
- **Mods and plugins:** search Modrinth for what fits your server, install it with everything it needs, update it, turn it off, or upload your own `.jar` files.
- **Console:** live output, commands and command history.
- **Worlds:** create normal, superflat, large biomes or amplified worlds, import a `.zip` or `.tar.gz`, switch between worlds, back up while people play, restore. Imports and restores never overwrite a world.
- **Files:** upload files and folders, edit, rename, unpack, download.
- **Players:** operators, whitelist, kicks and bans.

## Install on CasaOS

### Build it on the CasaOS machine

Download this repository to the machine, open a terminal in its folder, and run:

```bash
sudo docker compose up -d --build
```

Then open `http://<your-casaos-address>:8099` and set a password.

### Or install it from the CasaOS screen

1. In CasaOS choose **+**, **Install a customized app**, **Import**.
2. Paste the contents of [casaos-import.yml](casaos-import.yml) and install.

This uses the image that GitHub builds from this repository on every push to `main`. The package has to be public for CasaOS to download it.

## Good to know

- Servers get ports 25565 to 25575, one each. To let friends join over the internet, forward that port on your router, and turn on the whitelist.
- Do not forward port 8099. The panel uses plain HTTP and is meant for your home network. Use a VPN such as Tailscale to reach it from outside.
- Everything is in `/DATA/AppData/blockyard`: `servers`, `backups` and downloaded `java` versions.
- Mods that need another port, such as Simple Voice Chat (24454/udp), need that port added under `ports` in the compose file.
- Forgot the password? Stop the app, delete `/DATA/AppData/blockyard/auth.json`, and start it again to set a new one.
- Moving a world from a modded server to Paper or Vanilla removes modded blocks and items. Changing type or version in Settings makes a backup first.

| Variable | Default | Purpose |
| --- | --- | --- |
| `PORT` | `8099` | Port of the panel |
| `GAME_PORT_MIN`, `GAME_PORT_MAX` | `25565`, `25575` | Ports for Minecraft servers. Change `ports` to match. |
| `PUID`, `PGID` | `1000` | User and group that own the files |
| `DATA_DIR` | `/data` | Where everything is stored |

## Develop

```bash
npm install
```

```bash
npm start
```

```bash
npm test
```

The tests replace the download sites and Java with stand-ins, so they need no internet connection.

Licences of the bundled font, icons and library are in `public/vendor/LICENSES.txt`.
