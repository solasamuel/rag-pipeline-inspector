## Overview

Every night starts with calibration frames, in this order: bias, darks, then flat fields. Take them before the dome opens so that stray light cannot reach the detector. Calibration frames are stored with the night's data under calib/ and are named by type and filter.

## Bias frames

Take 21 bias frames at zero exposure with the shutter closed. Combine them with a median; a single bias frame is too noisy to subtract on its own.

## Dark frames

Dark frames must match the exposure time and detector temperature of the science frames. Take at least ten per exposure time, with the camera at its operating temperature of -100 °C.

### Exposure times

Dome flat exposure times by filter, with the flat-field lamps at setting 3: B 12 seconds, V 8 seconds, R 8 seconds, I 5 seconds, H-alpha 40 seconds. Aim for a mean level of about 30,000 counts, half of full well. If the mean is below 15,000 counts, lengthen the exposure; above 45,000, shorten it. Take seven flats per filter and median-combine them. Check the first frame of each filter before taking the rest: a gradient across the frame means the screen is not evenly lit and the lamp angle needs adjusting.

### Twilight flats

Twilight flats need a clear western sky. Start about 20 minutes after sunset in the bluest filter and move redward as the sky darkens, lengthening exposures to track the fading light.

### Lamps

The flat-field lamps are switched from the control room panel. Let them warm up for five minutes before the first exposure; the output drifts while they are cold.
