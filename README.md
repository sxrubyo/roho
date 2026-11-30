# Roho

Control remoto web para televisores LG webOS y Google TV / Android TV en la red local.

## Empezar

Necesitas Node.js 22 o superior (con npm), Git y un computador en la misma red que tu TV. Mientras el repositorio sea privado, tu cuenta de GitHub debe tener acceso de lectura y estar autenticada en Git para HTTPS.

```sh
npm exec --yes --package=git+https://github.com/sxrubyo/roho.git -- roho
```

Se abre [Roho en tu navegador](http://localhost:3210). En **Mi TV**, elige **Añadir dispositivo**, busca el televisor o escribe su IP y sigue las indicaciones de emparejamiento. Enciende el TV para vincularlo por primera vez. Las funciones disponibles dependen del modelo.

Deja la terminal abierta mientras uses Roho. Para detenerlo, pulsa Ctrl+C. Para volver a abrirlo, ejecuta el mismo comando. Los dispositivos y rutinas se guardan en el perfil del usuario, en `%LOCALAPPDATA%\ControlTV` en Windows o en `~/.control-tv` en macOS y Linux. Puedes elegir otro directorio con `REMOTE_DATA_DIR`.

## Desarrollo

```sh
git clone https://github.com/sxrubyo/roho.git
cd roho
npm ci
npm test
npm start
```
