![Roho en un celular, con YouTube abierto y la rueda de navegación en primer plano](docs/images/roho-portada.png)

# Roho

Controla el televisor desde el navegador de tu computador o celular. Roho se ejecuta en tu red local, sin anuncios ni cuenta de usuario. Funciona con **LG webOS** y **Google TV / Android TV**.

[Inicio rápido](#inicio-rápido) · [Compatibilidad](#compatibilidad) · [Rutinas](#rutinas) · [Descargar ZIP](https://github.com/sxrubyo/roho/archive/refs/heads/main.zip)

## Inicio rápido

Necesitas **Node.js 22 o superior** con npm, **Git** y un computador conectado a la misma red que el televisor. Puedes usar Wi-Fi o Ethernet.

```sh
npm exec --yes --package=git+https://github.com/sxrubyo/roho.git -- roho
```

1. **Enciende el televisor.** Roho abre [localhost:3210](http://localhost:3210) en el navegador del computador.
2. **Vincúlalo en Mi TV.** Pulsa **Añadir dispositivo** y luego **Buscar dispositivos**. También puedes escribir la IP que aparece en los ajustes de red del televisor.
3. **Confirma el emparejamiento.** En LG, acepta la solicitud en la pantalla. En Google TV / Android TV, introduce en Roho el código que muestra el televisor.

**Para usar el celular**, abre **Celular** en Roho y visita la dirección que aparece allí desde un teléfono conectado al mismo Wi-Fi. Mantén Roho en ejecución en el computador mientras uses el control o tengas programaciones pendientes. Para detener el servicio, pulsa `Ctrl+C` en la terminal.

## Compatibilidad

| Función | LG webOS | Google TV / Android TV |
| --- | --- | --- |
| Flechas, OK y reproducción | Sí | Según las funciones que anuncie el equipo |
| Escribir en el TV | En campos compatibles | En campos compatibles |
| Abrir aplicaciones | Catálogo del televisor y favoritos | Accesos compatibles |
| Cursor y selección de entradas HDMI | En modelos compatibles | — |
| Ver la pantalla y descargar una captura | En modelos y contenidos compatibles | — |

Puedes vincular varios televisores y elegir uno distinto en cada pestaña desde **Mi TV**.

## Rutinas

Graba una secuencia de botones mientras usas el control. Por ejemplo, abre Spotify, espera a que cargue y navega hasta una lista. Al terminar, puedes probar la secuencia y guardarla con un nombre y un icono para ejecutarla con un toque.

En **Programaciones** puedes combinar acciones, ajustar las esperas y elegir cuándo se ejecutan. Cada programación queda asociada a su televisor.

## Datos locales

Cada instalación empieza con la lista de televisores vacía. Los emparejamientos, las rutinas y el historial se guardan en el perfil del usuario.

| Sistema | Carpeta |
| --- | --- |
| Windows | `%LOCALAPPDATA%\ControlTV` |
| macOS y Linux | `~/.control-tv` |

Para usar otra carpeta, define la variable `REMOTE_DATA_DIR` antes de iniciar Roho. Para trabajar con el código, consulta la [guía de desarrollo](CONTRIBUTING.md).
