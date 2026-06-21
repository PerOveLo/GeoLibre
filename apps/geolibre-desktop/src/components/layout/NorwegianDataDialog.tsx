import { useAppStore } from "@geolibre/core";
import type { MapController } from "@geolibre/map";
import {
  Button,
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
  ScrollArea,
  Separator,
} from "@geolibre/ui";
import { Check, MapPin, Plus } from "lucide-react";
import { type RefObject, useEffect, useMemo, useState } from "react";
import { useTranslation } from "react-i18next";
import {
  buildNorwegianLayer,
  getNorwegianDatasetsByCategory,
  NORWEGIAN_CITIES,
  type NorwegianCityId,
  type NorwegianDataset,
} from "../../lib/norwegian-data";

interface NorwegianDataDialogProps {
  open: boolean;
  mapControllerRef: RefObject<MapController | null>;
  onOpenChange: (open: boolean) => void;
}

function errorMessage(error: unknown, fallback: string): string {
  if (error instanceof Error) return error.message;
  if (typeof error === "string" && error.trim()) return error;
  return fallback;
}

export function NorwegianDataDialog({
  open,
  mapControllerRef,
  onOpenChange,
}: NorwegianDataDialogProps) {
  const { t } = useTranslation();
  const addLayer = useAppStore((s) => s.addLayer);
  const groups = useMemo(() => getNorwegianDatasetsByCategory(), []);

  const [selectedCity, setSelectedCity] = useState<NorwegianCityId>("oslo");
  const [busyId, setBusyId] = useState<string | null>(null);
  const [addedIds, setAddedIds] = useState<Record<string, true>>({});
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (open) {
      setError(null);
      setAddedIds({});
      setBusyId(null);
    }
  }, [open]);

  const zoomToCity = (cityId: NorwegianCityId) => {
    setSelectedCity(cityId);
    const city = NORWEGIAN_CITIES.find((c) => c.id === cityId);
    if (city) mapControllerRef.current?.fitBounds(city.bounds);
  };

  const handleAdd = async (dataset: NorwegianDataset) => {
    setError(null);
    setBusyId(dataset.id);
    try {
      const layer = await buildNorwegianLayer(dataset);
      addLayer(layer);
      setAddedIds((current) => ({ ...current, [dataset.id]: true }));
      // GBFS point layers carry their own geometry, so fit to the data.
      // Nationwide raster/WMS layers have no useful bounds — frame the
      // currently selected demo city instead so the layer is visible at once.
      if (layer.geojson) {
        mapControllerRef.current?.fitLayer(layer);
      } else {
        const city = NORWEGIAN_CITIES.find((c) => c.id === selectedCity);
        if (city) mapControllerRef.current?.fitBounds(city.bounds);
      }
    } catch (err) {
      setError(
        `${dataset.name}: ${errorMessage(err, t("norwegianData.addError"))}`,
      );
    } finally {
      setBusyId(null);
    }
  };

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-w-2xl">
        <DialogHeader>
          <DialogTitle>{t("norwegianData.title")}</DialogTitle>
          <DialogDescription>
            {t("norwegianData.description")}
          </DialogDescription>
        </DialogHeader>

        <div className="flex items-center gap-2">
          <span className="text-xs text-muted-foreground">
            {t("norwegianData.zoomTo")}
          </span>
          {NORWEGIAN_CITIES.map((city) => (
            <Button
              key={city.id}
              type="button"
              size="sm"
              variant={selectedCity === city.id ? "secondary" : "outline"}
              onClick={() => zoomToCity(city.id)}
            >
              <MapPin className="mr-1 h-3.5 w-3.5" />
              {city.name}
            </Button>
          ))}
        </div>

        {error ? (
          <p className="text-sm text-destructive" role="alert">
            {error}
          </p>
        ) : null}

        <ScrollArea className="max-h-[55vh] pr-3">
          <div className="space-y-4">
            {groups.map((group) => (
              <section key={group.category}>
                <h3 className="mb-1 text-xs font-semibold uppercase tracking-wide text-muted-foreground">
                  {group.label}
                </h3>
                <Separator className="mb-2" />
                <div className="space-y-1.5">
                  {group.datasets.map((dataset) => {
                    const added = addedIds[dataset.id];
                    const busy = busyId === dataset.id;
                    return (
                      <div
                        key={dataset.id}
                        className="flex items-start justify-between gap-3 rounded-md border border-border/60 px-3 py-2"
                      >
                        <div className="min-w-0">
                          <p className="text-sm font-medium">{dataset.name}</p>
                          <p className="text-xs text-muted-foreground">
                            {dataset.description}
                          </p>
                          <p className="mt-0.5 text-[10px] text-muted-foreground/70">
                            {dataset.attribution}
                          </p>
                        </div>
                        <Button
                          type="button"
                          size="sm"
                          variant={added ? "secondary" : "default"}
                          disabled={busy}
                          onClick={() => handleAdd(dataset)}
                        >
                          {added ? (
                            <Check className="mr-1 h-3.5 w-3.5" />
                          ) : (
                            <Plus className="mr-1 h-3.5 w-3.5" />
                          )}
                          {busy
                            ? t("norwegianData.adding")
                            : added
                              ? t("norwegianData.added")
                              : t("norwegianData.add")}
                        </Button>
                      </div>
                    );
                  })}
                </div>
              </section>
            ))}
          </div>
        </ScrollArea>
      </DialogContent>
    </Dialog>
  );
}
