"""Great-circle maths on a spherical Earth. Angles in degrees, distances in km."""
import numpy as np

EARTH_KM = 6371.0


def haversine(lat1, lon1, lat2, lon2):
    lat1, lon1, lat2, lon2 = map(np.radians, (lat1, lon1, lat2, lon2))
    a = np.sin((lat2 - lat1) / 2) ** 2 + np.cos(lat1) * np.cos(lat2) * np.sin((lon2 - lon1) / 2) ** 2
    return 2 * EARTH_KM * np.arcsin(np.sqrt(np.clip(a, 0, 1)))


def bearing(lat1, lon1, lat2, lon2):
    """Initial true course from point 1 to point 2."""
    lat1, lon1, lat2, lon2 = map(np.radians, (lat1, lon1, lat2, lon2))
    d = lon2 - lon1
    y = np.sin(d) * np.cos(lat2)
    x = np.cos(lat1) * np.sin(lat2) - np.sin(lat1) * np.cos(lat2) * np.cos(d)
    return np.degrees(np.arctan2(y, x)) % 360


def destination(lat, lon, course, km):
    """Where you are after flying `km` from a point on an initial `course`."""
    lat, lon, course = map(np.radians, (lat, lon, course))
    r = np.asarray(km) / EARTH_KM
    lat2 = np.arcsin(np.clip(np.sin(lat) * np.cos(r) + np.cos(lat) * np.sin(r) * np.cos(course), -1, 1))
    lon2 = lon + np.arctan2(np.sin(course) * np.sin(r) * np.cos(lat), np.cos(r) - np.sin(lat) * np.sin(lat2))
    return np.degrees(lat2), wrap_lon(np.degrees(lon2))


def wrap_lon(lon):
    return (np.asarray(lon) + 180) % 360 - 180
